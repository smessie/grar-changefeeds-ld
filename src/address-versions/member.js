import { DataFactory } from 'n3';
import { basePuri, SAFE_IRI } from './rules.js';
import { PREFIXES } from './prefixes.js';

const { namedNode, blankNode, literal, quad } = DataFactory;

export { PREFIXES };

export const STREAM_IRI = 'https://data.vlaanderen.be/id/ldes/adresversies';
export const TOMBSTONE_CLASS = PREFIXES.as + 'Tombstone';
const NAAMRUIMTE = 'https://data.vlaanderen.be/id/adres';

const P = PREFIXES;

const nn = (iri) => namedNode(iri);
const str = (v) => literal(v, nn(P.xsd + 'string'));
const dateTime = (v) => literal(v, nn(P.xsd + 'dateTime'));
const isIri = (v) => typeof v === 'string' && SAFE_IRI.test(v);

export function memberQuads(record) {
  const { puri, objectId, versieId, ceId, time, eventType, tombstone, revisionOf, quads } = record;
  // Defence in depth: process.js validates these before a member is ever stored.
  if (!isIri(puri)) throw new Error(`unsafe member IRI ${JSON.stringify(puri)}`);
  if (typeof objectId !== 'string' || !/^\d+$/.test(objectId)) {
    throw new Error(`objectId ${JSON.stringify(objectId)} is not numeric`);
  }
  if (revisionOf != null && !isIri(revisionOf)) throw new Error(`unsafe revision IRI ${JSON.stringify(revisionOf)}`);
  const s = nn(puri);
  const q = [];
  const add = (subject, predicate, object) => q.push(quad(subject, nn(predicate), object));

  if (tombstone) {
    add(s, P.rdf + 'type', nn(TOMBSTONE_CLASS));
    add(s, P.as + 'formerType', nn(P.adres + 'Adres'));
    add(s, P.as + 'deleted', dateTime(time));
  } else {
    add(s, P.rdf + 'type', nn(P.adres + 'Adres'));
  }
  add(s, P.dcterms + 'isVersionOf', nn(basePuri(objectId)));
  add(s, P.prov + 'generatedAtTime', dateTime(time));
  if (revisionOf) add(s, P.prov + 'wasRevisionOf', nn(revisionOf));
  add(s, P.generiek + 'versieIdentificator', str(versieId));
  add(s, P.generiek + 'lokaleIdentificator', str(objectId));
  add(s, P.generiek + 'naamruimte', str(NAAMRUIMTE));
  add(s, P.ce + 'id', str(ceId));
  if (typeof eventType === 'string' && eventType !== '') add(s, P.cf + 'basisregisterseventtype', str(eventType));

  if (tombstone) return q;

  // Relabel the state's quads: the base subject becomes the version, blank nodes get a per-event prefix.
  const base = basePuri(objectId);
  const blank = (t) => (t.termType === 'BlankNode' ? blankNode(`b${ceId}_${t.value}`) : t);
  for (const x of quads) {
    if (x.object.termType === 'NamedNode' && !isIri(x.object.value)) {
      throw new Error(`unsafe IRI ${JSON.stringify(x.object.value)} in the state of ${objectId}`);
    }
    const subject = x.subject.termType === 'NamedNode' && x.subject.value === base ? s : blank(x.subject);
    q.push(quad(subject, x.predicate, blank(x.object)));
  }
  return q;
}

export function streamQuads() {
  const s = nn(STREAM_IRI);
  const add = (p, o) => quad(s, nn(p), o);
  return [
    add(P.rdf + 'type', nn(P.ldes + 'EventStream')),
    add(P.ldes + 'versionOfPath', nn(P.dcterms + 'isVersionOf')),
    add(P.ldes + 'timestampPath', nn(P.prov + 'generatedAtTime')),
    add(P.ldes + 'versionDeletePath', nn(P.rdf + 'type')),
    add(P.ldes + 'versionDeleteObject', nn(TOMBSTONE_CLASS)),
  ];
}
