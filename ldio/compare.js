// Compares the members of the local LDES Server (feed B in LDIO) with the prototype's golden output.
// Usage: node ldio/compare.js [--server http://localhost:8080] [--view adres-versions/paged]
//                             [--golden test/golden/adres-events.nt]
// The golden members are first rewritten to the member shape of the pipeline (see toPipelineShape). Then members are
// compared per member IRI, up to blank node labels (RDF canonicalisation). Exit 1 on any
// difference that is not listed in INTENDED, on a missing or extra member, or on a member the LDES Server
// should not have accepted (Review Focus 5: one IRI subject, every blank node referenced once, xsd:dateTime).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import jsonld from 'jsonld';
import { DataFactory, Parser, Writer } from 'n3';

const TREE = 'https://w3id.org/tree#';
const XSD_DATETIME = 'http://www.w3.org/2001/XMLSchema#dateTime';
const PROV = 'http://www.w3.org/ns/prov#';
const DCTERMS_CREATED = 'http://purl.org/dc/terms/created';
const CE_ID = 'https://w3id.org/cloudevents#id';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const ADMS = 'http://www.w3.org/ns/adms#';
const ADRES = 'https://data.vlaanderen.be/ns/adres#';
const GENERIEK = 'https://data.vlaanderen.be/ns/generiek#';
const CF = 'https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#';

// Triples of the golden members that the pipeline does not produce, on purpose (see README "Feeds in LDIO").
export const INTENDED = [
  {
    predicate: CF + 'basisregisterseventtype',
    why: 'GRAR extension attribute of the envelope; the generic components carry no logic or data from it',
  },
];

// Predicates that the pipeline writes differently than the prototype.
const RENAMED = new Map([
  [PROV + 'generatedAtTime', DCTERMS_CREATED],
  [ADRES + 'Adresvoorstelling.busnummer', ADRES + 'busnummer'],
  ['https://www.w3.org/ns/locn#geometry', 'http://www.w3.org/ns/locn#geometry'],
]);
const IDENTIFIER_PARTS = new Set(['naamruimte', 'lokaleIdentificator', 'versieIdentificator'].map((n) => GENERIEK + n));

// Rewrites golden members (prototype) to the member shape of sparql/adres-versions.rq: the member IRI ends with the
// CloudEvent id (also in a prov:wasRevisionOf link), the identifier parts are on an adms:identifier node, and some
// predicates are renamed.
export function toPipelineShape(members) {
  const { namedNode, blankNode, quad } = DataFactory;
  const memberIri = (iri) => {
    const eventId = members.get(iri)?.find((q) => q.subject.value === iri && q.predicate.value === CE_ID)?.object.value;
    if (eventId === undefined) throw new Error(`golden member ${iri} is missing or has no ce:id`);
    return namedNode(`${iri}/${encodeURIComponent(eventId)}`);
  };
  const out = new Map();
  for (const [iri, quads] of members) {
    const member = memberIri(iri);
    const identifier = blankNode();
    const structured = blankNode();
    const rewritten = quads.map((q) => {
      const onMember = q.subject.value === iri;
      if (onMember && IDENTIFIER_PARTS.has(q.predicate.value)) return quad(structured, q.predicate, q.object);
      if (onMember && q.predicate.value === PROV + 'wasRevisionOf') return quad(member, q.predicate, memberIri(q.object.value));
      const predicate = RENAMED.has(q.predicate.value) ? namedNode(RENAMED.get(q.predicate.value)) : q.predicate;
      return quad(onMember ? member : q.subject, predicate, q.object);
    });
    rewritten.push(
      quad(member, namedNode(ADMS + 'identifier'), identifier),
      quad(identifier, namedNode(RDF_TYPE), namedNode(ADMS + 'Identifier')),
      quad(identifier, namedNode(GENERIEK + 'gestructureerdeIdentificator'), structured),
      quad(structured, namedNode(RDF_TYPE), namedNode(GENERIEK + 'GestructureerdeIdentificator')),
    );
    out.set(member.value, rewritten);
  }
  return out;
}

// The members of a set of quads: version IRI -> its triples (the subject and the blank nodes it reaches).
export function membersOf(quads, memberIris) {
  const bySubject = new Map();
  for (const q of quads) {
    const key = q.subject.termType + ':' + q.subject.value;
    if (!bySubject.has(key)) bySubject.set(key, []);
    bySubject.get(key).push(q);
  }
  const members = new Map();
  for (const iri of memberIris) {
    const out = [];
    const seen = new Set();
    const queue = ['NamedNode:' + iri];
    while (queue.length) {
      const key = queue.shift();
      if (seen.has(key)) continue;
      seen.add(key);
      for (const q of bySubject.get(key) ?? []) {
        out.push(q);
        if (q.object.termType === 'BlankNode') queue.push('BlankNode:' + q.object.value);
      }
    }
    members.set(iri, out);
  }
  return members;
}

// Review Focus 5 on one member: exactly one IRI subject, every blank node object of exactly one triple,
// and dcterms:created typed xsd:dateTime.
export function shapeProblems(quads) {
  const problems = [];
  const iriSubjects = new Set(quads.filter((q) => q.subject.termType === 'NamedNode').map((q) => q.subject.value));
  if (iriSubjects.size !== 1) problems.push(`${iriSubjects.size} IRI subjects`);
  const refs = new Map();
  for (const q of quads) if (q.object.termType === 'BlankNode') refs.set(q.object.value, (refs.get(q.object.value) ?? 0) + 1);
  for (const q of quads) if (q.subject.termType === 'BlankNode' && !refs.has(q.subject.value)) refs.set(q.subject.value, 0);
  for (const [b, n] of refs) if (n !== 1) problems.push(`blank node ${b} referenced ${n} times`);
  const times = quads.filter((q) => q.predicate.value === DCTERMS_CREATED);
  if (times.length !== 1 || times[0].object.datatype?.value !== XSD_DATETIME) {
    problems.push('dcterms:created missing, repeated or not xsd:dateTime');
  }
  return problems;
}

async function canonicalLines(quads) {
  const nquads = new Writer({ format: 'N-Quads' }).quadsToString(quads);
  const canonical = await jsonld.canonize(nquads, { algorithm: 'RDFC-1.0', inputFormat: 'application/n-quads', format: 'application/n-quads' });
  return canonical.split('\n').filter(Boolean);
}

// Compares two member maps. Returns { unexpected, intended } with one entry per member that differs.
export async function compareMembers(golden, actual, intended = INTENDED) {
  const intendedPredicates = new Set(intended.map((i) => i.predicate));
  const unexpected = [];
  const intendedSeen = [];
  for (const iri of [...new Set([...golden.keys(), ...actual.keys()])].sort()) {
    if (!actual.has(iri)) {
      unexpected.push({ member: iri, problem: 'missing in the LDES Server' });
      continue;
    }
    if (!golden.has(iri)) {
      unexpected.push({ member: iri, problem: 'not in the golden output' });
      continue;
    }
    const kept = golden.get(iri).filter((q) => !intendedPredicates.has(q.predicate.value));
    const dropped = golden.get(iri).length - kept.length;
    if (dropped) intendedSeen.push({ member: iri, problem: `${dropped} intended triple(s) not produced` });
    const [g, a] = await Promise.all([canonicalLines(kept), canonicalLines(actual.get(iri))]);
    const gs = new Set(g);
    const as = new Set(a);
    const onlyGolden = g.filter((l) => !as.has(l));
    const onlyActual = a.filter((l) => !gs.has(l));
    if (onlyGolden.length || onlyActual.length) unexpected.push({ member: iri, problem: 'triples differ', onlyGolden, onlyActual });
  }
  return { unexpected, intended: intendedSeen };
}

// Reads every page of a view, following tree:relation / tree:node. Returns { quads, memberIris }.
export async function fetchView(startUrl, fetchImpl = fetch) {
  const quads = [];
  const memberIris = new Set();
  const seen = new Set();
  const queue = [startUrl];
  while (queue.length) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    const res = await fetchImpl(url, { headers: { accept: 'text/turtle' } });
    if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
    const page = new Parser({ baseIRI: url, format: 'text/turtle' }).parse(await res.text());
    for (const q of page) {
      if (q.predicate.value === TREE + 'member') memberIris.add(q.object.value);
      else if (q.predicate.value === TREE + 'node') queue.push(q.object.value);
      quads.push(q);
    }
  }
  return { quads, memberIris: [...memberIris], pages: seen.size };
}

function goldenMembers(path) {
  const quads = new Parser({ format: 'N-Triples' }).parse(readFileSync(path, 'utf8'));
  const memberIris = quads.filter((q) => q.predicate.value === TREE + 'member').map((q) => q.object.value);
  return membersOf(quads, memberIris);
}

async function main(argv) {
  const opt = (name, fallback) => {
    const i = argv.indexOf(name);
    return i === -1 ? fallback : argv[i + 1];
  };
  const server = opt('--server', 'http://localhost:8080');
  const view = opt('--view', 'adres-versions/paged');
  const goldenPath = opt('--golden', fileURLToPath(new URL('../test/golden/adres-events.nt', import.meta.url)));

  const golden = toPipelineShape(goldenMembers(goldenPath));
  const { quads, memberIris, pages } = await fetchView(`${server}/${view}`);
  const actual = membersOf(quads, memberIris);
  console.log(`golden: ${golden.size} member(s); LDES Server: ${actual.size} member(s) on ${pages} page(s)`);

  // Findings grouped by member.
  const byMember = new Map();
  const note = (iri, line) => byMember.set(iri, [...(byMember.get(iri) ?? []), line]);
  let failed = false;
  for (const [iri, member] of actual) {
    const problems = shapeProblems(member);
    if (problems.length) {
      failed = true;
      note(iri, `  UNEXPECTED shape: ${problems.join('; ')}`);
    }
  }
  const { unexpected, intended } = await compareMembers(golden, actual);
  for (const d of intended) note(d.member, `  intended: ${d.problem}`);
  for (const d of unexpected) {
    failed = true;
    note(d.member, `  UNEXPECTED: ${d.problem}`);
    for (const l of d.onlyGolden ?? []) note(d.member, `    - golden only: ${l}`);
    for (const l of d.onlyActual ?? []) note(d.member, `    + LDES only:   ${l}`);
  }
  for (const [iri, lines] of [...byMember].sort(([a], [b]) => (a < b ? -1 : 1))) console.log(`\n${iri}\n${lines.join('\n')}`);
  console.log(failed ? '\nResult: unexpected differences' : '\nResult: no unexpected differences');
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
