// Pure merge rules: fold the fields of GRAR address change events into full address versions,
// as a diff on an RDF state. No I/O; inputs are never mutated.
import { DataFactory } from 'n3';
import { MAPPING } from './mapping.js';
import { valueKey } from './event-fields.js';
import { PREFIXES } from './prefixes.js';
import { SAFE_IRI } from '../rdf.js';

const { namedNode, blankNode, quad } = DataFactory;

const ADDRESS_PREFIX = 'basisregisters.address.';
const ID_BASE = 'https://data.vlaanderen.be/id/adres';

const P = PREFIXES;
const RDF_TYPE = P.rdf + 'type';
const ADRES_POSITIE = P.adres + 'positie';
const GEOGRAFISCHE_POSITIE = P.generiek + 'GeografischePositie';
const LOCN_GEOMETRY = P.locn + 'geometry';
const SF_POINT = P.sf + 'Point';
const AS_GML = P.geo + 'asGML';
const GML_LITERAL = P.geo + 'gmlLiteral';

export const REPORT = Object.freeze({
  createOnExisting: 'create-on-existing',
  oudeWaardeMismatch: 'oudeWaarde-mismatch',
  updateAfterDelete: 'update-after-delete',
  deleteAfterDelete: 'delete-after-delete',
  unknownObject: 'unknown-object',
  transformSkipped: 'transform-skipped',
  unsupportedObject: 'unsupported-object',
  versieIdCollision: 'versieId-collision',
  invalidId: 'invalid-id',
  historyStart: 'history-not-starting-with-create',
  backfillFailed: 'backfill-failed',
  unmappedAttribute: 'unmapped-attribute',
  invalidValue: 'invalid-value',
  outOfOrder: 'out-of-order',
  noPayloadContext: 'no-payload-context',
  duplicateAttribute: 'duplicate-attribute',
  stateRepaired: 'state-repaired',
  eventAnnulled: 'event-annulled',
  correctionHistoryOnly: 'correction-history-only',
});

export const TRANSFORM_SKIPPED_DETAIL = 'transform events are not applied';
export const CATEGORIES = ['gemistEvent', 'inhoudCorrectie'];

const CORRECTION_TYPE = /^basisregisters\.address\.correction\.(create|update|delete|transform)\.v\d+$/;
export const isCorrection = (type) => typeof type === 'string' && CORRECTION_TYPE.test(type);

// The kind of a basisregisters.address.* CloudEvents type, else null. A correction gives the kind it
// corrects ("correction.update" -> "update"); a correction of any other kind gives null.
export function kindOf(type) {
  if (typeof type !== 'string' || !type.startsWith(ADDRESS_PREFIX)) return null;
  const parts = type.split('.');
  if (parts[2] === 'correction') return isCorrection(type) ? parts[3] : null;
  return parts[2] ?? null;
}

// The versieId a member is stored under. A correction without one, or an inhoudCorrectie that reuses the
// versieId of the version it corrects, takes the event's ce:time, so it cannot replace that version's member.
export function effectiveVersieId(fields) {
  const { versieId } = fields;
  if (!isCorrection(fields.type)) return versieId;
  if (versieId === null || versieId === undefined) return fields.time;
  if (fields.categorie === 'inhoudCorrectie' && versieId === fields.corrigeertVersieId) return fields.time;
  return versieId;
}

export { SAFE_IRI };

export const basePuri = (objectId) => `${ID_BASE}/${objectId}`;
export const versionPuri = (objectId, versieId) => `${ID_BASE}/${objectId}/${versieId}`;

const isLiteralOf = (v, datatype) => v.termType === 'Literal' && !v.language && v.datatype?.value === datatype;
const MATCHES = {
  iri: (v) => v.termType === 'NamedNode' && SAFE_IRI.test(v.value),
  string: (v) => isLiteralOf(v, P.xsd + 'string'),
  boolean: (v) => isLiteralOf(v, P.xsd + 'boolean'),
  point: (v) => v.termType === 'Point' && isLiteralOf(v.gml, GML_LITERAL),
};

const byKey = (values) => [...values].sort((a, b) => (valueKey(a) < valueKey(b) ? -1 : valueKey(a) > valueKey(b) ? 1 : 0));
const keysOf = (values) => [...new Set(values.map(valueKey))].sort();
const sameKeys = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);

// The state as two maps of predicate -> Value[]: one on the address, one on the position node.
// Geometry nodes become Point values, so they compare by their geo:asGML literal.
function parseState(quads, subject) {
  const address = new Map();
  const position = new Map();
  const add = (map, p, v) => map.set(p, [...(map.get(p) ?? []), v]);
  const bySubject = new Map();
  for (const q of quads) {
    if (!bySubject.has(q.subject.value)) bySubject.set(q.subject.value, []);
    bySubject.get(q.subject.value).push(q);
  }
  for (const q of bySubject.get(subject) ?? []) {
    if (q.predicate.value !== ADRES_POSITIE) add(address, q.predicate.value, q.object);
  }
  for (const q of bySubject.get('pos') ?? []) {
    const p = q.predicate.value;
    if (p === RDF_TYPE) continue;
    if (p === LOCN_GEOMETRY && q.object.termType === 'BlankNode') {
      const gml = (bySubject.get(q.object.value) ?? []).find((g) => g.predicate.value === AS_GML);
      if (gml) add(position, p, { termType: 'Point', gml: gml.object });
      continue;
    }
    add(position, p, q.object);
  }
  return { address, position };
}

const quadKey = (q) => `${valueKey(q.subject)} ${valueKey(q.predicate)} ${valueKey(q.object)}`;

function serializeState({ address, position }, subject) {
  const s = namedNode(subject);
  const pos = blankNode('pos');
  const out = [];
  for (const [p, values] of address) for (const v of values) out.push(quad(s, namedNode(p), v));
  let hasPos = false;
  for (const [p, values] of position) {
    if (p === LOCN_GEOMETRY) continue;
    for (const v of values) {
      hasPos = true;
      out.push(quad(pos, namedNode(p), v));
    }
  }
  const points = byKey(position.get(LOCN_GEOMETRY) ?? []);
  points.forEach((point, n) => {
    const g = blankNode(`g${n}`);
    hasPos = true;
    out.push(quad(pos, namedNode(LOCN_GEOMETRY), g));
    out.push(quad(g, namedNode(RDF_TYPE), namedNode(SF_POINT)));
    out.push(quad(g, namedNode(AS_GML), point.gml));
  });
  if (hasPos) {
    out.push(quad(s, namedNode(ADRES_POSITIE), pos));
    out.push(quad(pos, namedNode(RDF_TYPE), namedNode(GEOGRAFISCHE_POSITIE)));
  }
  const keyed = out.map((q) => [quadKey(q), q]);
  keyed.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return keyed.map(([, q]) => q);
}

// Applies the mapped attributes of one event to the parsed state. With compare, the `expect` field
// (`oude`, or `foute` for a content correction) is checked against the current values first (update);
// without, it is ignored (create).
function applyAttributes(parsed, attributes, { skip, compare, report, expect = 'oude' }) {
  const counts = new Map();
  for (const { cls } of attributes) counts.set(cls, (counts.get(cls) ?? 0) + 1);
  const duplicates = new Set();
  for (const attribute of attributes) {
    const { cls, nieuwe } = attribute;
    const def = cls === null ? undefined : Object.hasOwn(MAPPING, cls) ? MAPPING[cls] : undefined;
    if (!def || skip.has(cls)) continue;
    if (counts.get(cls) > 1) {
      if (!duplicates.has(cls)) report(REPORT.duplicateAttribute, def.naam);
      duplicates.add(cls);
      continue;
    }
    const map = def.on === 'position' ? parsed.position : parsed.address;
    if (compare) {
      const expected = keysOf(attribute[expect] ?? []);
      const current = keysOf(map.get(def.predicate) ?? []);
      if (!sameKeys(expected, current)) {
        report(
          REPORT.oudeWaardeMismatch,
          `${def.naam}: expected [${expected.join(', ')}], current [${current.join(', ')}]`,
        );
      }
    }
    if (!nieuwe.every(MATCHES[def.expect])) {
      report(REPORT.invalidValue, `values not applied: ${def.naam}`);
      continue;
    }
    if (nieuwe.length) map.set(def.predicate, [...nieuwe]);
    else map.delete(def.predicate);
  }
}

function member(fields, versieId, quads, tombstone) {
  const { objectId } = fields;
  const revisionOf =
    isCorrection(fields.type) && fields.categorie === 'inhoudCorrectie' && fields.corrigeertVersieId
      ? versionPuri(objectId, fields.corrigeertVersieId)
      : null;
  return {
    puri: versionPuri(objectId, versieId),
    objectId,
    versieId,
    ceId: fields.ceId,
    time: fields.time,
    eventType: fields.eventType,
    tombstone,
    revisionOf,
    quads: [...quads],
  };
}

export function applyEvent(prev, fields, { skip = new Set() } = {}) {
  const kind = kindOf(fields?.type);
  const objectId = fields?.objectId ?? null;
  const ceId = fields?.ceId;
  const report = (k, detail) => ({ kind: k, ceId, objectId, detail });
  const skipped = (k, detail) => ({
    state: prev,
    member: null,
    reports: [report(k, detail)],
    skipped: true,
  });

  if (kind === null) return skipped(REPORT.unsupportedObject, `unsupported event type ${fields?.type}`);
  const correction = isCorrection(fields.type);
  if (correction && fields.invloed !== true) {
    return skipped(REPORT.correctionHistoryOnly, 'correction affects history only; not applied');
  }
  if (kind === 'transform') return skipped(REPORT.transformSkipped, TRANSFORM_SKIPPED_DETAIL);
  const attributes = fields.attributes ?? [];
  const versieId = effectiveVersieId(fields);
  const expect = correction && fields.categorie === 'inhoudCorrectie' ? 'foute' : 'oude';
  const subject = basePuri(objectId);

  const versionOf = (parsed, reports) => {
    const quads = serializeState(parsed, subject);
    return {
      state: { quads, deleted: false, versieId },
      member: member(fields, versieId, quads, false),
      reports,
      skipped: false,
    };
  };

  if (kind === 'create') {
    const reports = [];
    if (prev && !prev.deleted && !correction) {
      reports.push(report(REPORT.createOnExisting, 'create on a live address; state replaced'));
    }
    const parsed = { address: new Map(), position: new Map() };
    applyAttributes(parsed, attributes, { skip, compare: false, report: (k, d) => reports.push(report(k, d)) });
    return versionOf(parsed, reports);
  }

  if (kind === 'update' || kind === 'delete') {
    if (prev === null || prev === undefined) {
      return { ...skipped(REPORT.unknownObject, `${kind} on an unknown address`), state: null };
    }
    if (prev.deleted) {
      return kind === 'update'
        ? skipped(REPORT.updateAfterDelete, 'update on a deleted address')
        : skipped(REPORT.deleteAfterDelete, 'delete on a deleted address');
    }
    if (kind === 'delete') {
      return {
        state: { quads: [], deleted: true, versieId },
        member: member(fields, versieId, [], true),
        reports: [],
        skipped: false,
      };
    }
    const reports = [];
    const parsed = parseState(prev.quads, subject);
    applyAttributes(parsed, attributes, { skip, compare: true, expect, report: (k, d) => reports.push(report(k, d)) });
    return versionOf(parsed, reports);
  }

  return skipped(REPORT.unsupportedObject, `unsupported event kind ${kind}`);
}
