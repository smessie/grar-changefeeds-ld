import { DataFactory } from 'n3';
import { basePuri } from './rules.js';

const { namedNode, blankNode, literal, quad } = DataFactory;

export const PREFIXES = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  adres: 'https://data.vlaanderen.be/ns/adres#',
  generiek: 'https://data.vlaanderen.be/ns/generiek#',
  locn: 'https://www.w3.org/ns/locn#',
  sf: 'http://www.opengis.net/ont/sf#',
  geo: 'http://www.opengis.net/ont/geosparql#',
  dcterms: 'http://purl.org/dc/terms/',
  prov: 'http://www.w3.org/ns/prov#',
  as: 'https://www.w3.org/ns/activitystreams#',
  ldes: 'https://w3id.org/ldes#',
  tree: 'https://w3id.org/tree#',
  ce: 'https://w3id.org/cloudevents#',
  cf: 'https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#',
};

export const STREAM_IRI = 'https://data.vlaanderen.be/id/ldes/adresversies';
export const TOMBSTONE_CLASS = PREFIXES.as + 'Tombstone';
const NAAMRUIMTE = 'https://data.vlaanderen.be/id/adres';

const P = PREFIXES;

// The one attribute mapping table.
export const ATTRIBUTES = {
  huisnummer: { predicate: P.adres + 'huisnummer', kind: 'string' },
  busnummer: { predicate: P.adres + 'Adresvoorstelling.busnummer', kind: 'string' },
  status: { predicate: P.adres + 'Adres.status', kind: 'iri' },
  heeftStraatnaam: { predicate: P.adres + 'heeftStraatnaam', kind: 'iri' },
  heeftPostinfo: { predicate: P.adres + 'heeftPostinfo', kind: 'iri' },
  officieelToegekend: { predicate: P.adres + 'officieelToegekend', kind: 'boolean' },
  'positie.methode': { predicate: P.generiek + 'methode', kind: 'position-iri' },
  'positie.specificatie': { predicate: P.generiek + 'specificatie', kind: 'position-iri' },
  'positie.geometrie': { predicate: P.locn + 'geometry', kind: 'geometry' },
};

export const unmappedAttributes = (attrs) =>
  Object.keys(attrs ?? {}).filter((naam) => !Object.hasOwn(ATTRIBUTES, naam));

const nn = (iri) => namedNode(iri);
const str = (v) => literal(v, nn(P.xsd + 'string'));
const dateTime = (v) => literal(v, nn(P.xsd + 'dateTime'));
const SAFE_IRI = /^https?:\/\/[^<>"{}|^`\\\x00-\x20]+$/;
const isIri = (v) => typeof v === 'string' && SAFE_IRI.test(v);
const asList = (v) => (Array.isArray(v) ? v : [v]);

// Which values memberQuads can write, per mapping kind. List kinds accept one value or an array.
const VALID = {
  string: (v) => typeof v === 'string',
  iri: isIri,
  boolean: (v) => typeof v === 'boolean',
  'position-iri': isIri,
  geometry: (item) => item?.['@type'] === 'Punt' && typeof item.gml === 'string',
};
const LIST_KINDS = new Set(['iri', 'geometry']);
const values = (kind, value) => (LIST_KINDS.has(kind) ? asList(value) : [value]);

// Names of mapped attributes with a value (or list item) that memberQuads would not write.
export const droppedValues = (attrs) =>
  Object.entries(attrs ?? {})
    .filter(([naam, value]) => {
      const def = ATTRIBUTES[naam];
      return def && !values(def.kind, value).every(VALID[def.kind]);
    })
    .map(([naam]) => naam);

export function memberQuads(record) {
  const { puri, objectId, versieId, ceId, time, eventType, tombstone, attrs } = record;
  // Defence in depth: process.js validates these before a member is ever stored.
  if (!isIri(puri)) throw new Error(`unsafe member IRI ${JSON.stringify(puri)}`);
  if (typeof objectId !== 'string' || !/^\d+$/.test(objectId)) {
    throw new Error(`objectId ${JSON.stringify(objectId)} is not numeric`);
  }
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
  add(s, P.generiek + 'versieIdentificator', str(versieId));
  add(s, P.generiek + 'lokaleIdentificator', str(objectId));
  add(s, P.generiek + 'naamruimte', str(NAAMRUIMTE));
  add(s, P.ce + 'id', str(ceId));
  add(s, P.cf + 'basisregisterseventtype', str(eventType));

  if (tombstone) return q;

  const pos = blankNode(`b${ceId}_pos`);
  let hasPos = false;
  let g = 0;
  for (const [naam, value] of Object.entries(attrs ?? {})) {
    const def = ATTRIBUTES[naam];
    if (!def) continue;
    const valid = values(def.kind, value).filter(VALID[def.kind]);
    switch (def.kind) {
      case 'string':
        for (const v of valid) add(s, def.predicate, str(v));
        break;
      case 'iri':
        for (const v of valid) add(s, def.predicate, nn(v));
        break;
      case 'boolean':
        for (const v of valid) add(s, def.predicate, literal(String(v), nn(P.xsd + 'boolean')));
        break;
      case 'position-iri':
        for (const v of valid) {
          hasPos = true;
          add(pos, def.predicate, nn(v));
        }
        break;
      case 'geometry':
        for (const item of valid) {
          const node = blankNode(`b${ceId}_g${g++}`);
          hasPos = true;
          add(pos, def.predicate, node);
          add(node, P.rdf + 'type', nn(P.sf + 'Point'));
          add(node, P.geo + 'asGML', literal(item.gml, nn(P.geo + 'gmlLiteral')));
        }
        break;
    }
  }
  if (hasPos) {
    add(s, P.adres + 'positie', pos);
    add(pos, P.rdf + 'type', nn(P.generiek + 'GeografischePositie'));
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
