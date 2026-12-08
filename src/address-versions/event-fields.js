import { Store } from 'n3';
import { PREFIXES } from './prefixes.js';

const P = PREFIXES;
const CE_ID = P.ce + 'id';
const CE_TIME = P.ce + 'time';
const CE_TYPE = P.ce + 'type';
const EVENTTYPE = P.cf + 'basisregisterseventtype';
const OBJECT_ID = P.generiek + 'lokaleIdentificator';
const VERSIE_ID = P.generiek + 'versieIdentificator';
const ATTRIBUTEN = P.cf + 'attributen';
const OUDE = P.cf + 'oudeWaarde';
const NIEUWE = P.cf + 'nieuweWaarde';
const FOUTIEVE = P.cf + 'foutieveWaarde';
const INVLOED = P.cf + 'invloedOpHuidigeToestand';
const CATEGORIE = P.cf + 'correctieCategorie';
const CORRIGEERT = P.cf + 'corrigeert';
const CORRIGEERT_VERSIE_ID = P.cf + 'corrigeertVersieId';
const CE_DATASCHEMA = P.ce + 'dataschema';
const RDF_TYPE = P.rdf + 'type';
const SF_POINT = P.sf + 'Point';
const AS_GML = P.geo + 'asGML';

const escape = (s) =>
  s.replace(/[\\"\n\r\t]/g, (c) => ({ '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t' })[c]);

const ntriples = (t) => {
  if (t.termType === 'NamedNode') return `<${t.value}>`;
  if (t.termType === 'BlankNode') return `_:${t.value}`;
  if (t.termType === 'Literal') {
    if (t.language) return `"${escape(t.value)}"@${t.language}`;
    const dt = t.datatype?.value;
    return dt && dt !== P.xsd + 'string' ? `"${escape(t.value)}"^^<${dt}>` : `"${escape(t.value)}"`;
  }
  return String(t.value);
};

// Comparison and sort key of a Value.
export const valueKey = (v) => (v.termType === 'Point' ? `POINT ${ntriples(v.gml)}` : ntriples(v));

const subjectsOf = (store, predicate) => store.getSubjects(predicate, null, null);
const objectsOf = (store, s, predicate) => store.getObjects(s, predicate, null);

// ce:id, ce:type and ce:dataschema of the single envelope subject; all null when it is not unique.
export function readEnvelope(rdfEvent) {
  const none = { ceId: null, type: null, dataschema: null };
  const store = new Store(rdfEvent?.quads ?? []);
  const subjects = subjectsOf(store, CE_ID);
  if (subjects.length !== 1) return none;
  const first = (p) => objectsOf(store, subjects[0], p)[0]?.value ?? null;
  const ids = objectsOf(store, subjects[0], CE_ID);
  return ids.length === 1 ? { ceId: ids[0].value, type: first(CE_TYPE), dataschema: first(CE_DATASCHEMA) } : none;
}

export function readCeId(rdfEvent) {
  const store = new Store(rdfEvent?.quads ?? []);
  const subjects = subjectsOf(store, CE_ID);
  if (subjects.length !== 1) return null;
  const ids = objectsOf(store, subjects[0], CE_ID);
  return ids.length === 1 ? ids[0].value : null;
}

const one = (store, s, predicate, label) => {
  const o = objectsOf(store, s, predicate);
  return o.length ? { value: o[0].value } : { detail: `missing ${label}` };
};

// A blank node that is an sf:Point with exactly one geo:asGML literal becomes a Point value.
// Any other blank node is passed through as the raw term; the term-type check rejects it later.
function toValue(store, term) {
  if (term.termType !== 'BlankNode') return term;
  const isPoint = store.countQuads(term, RDF_TYPE, SF_POINT, null) > 0;
  const gml = objectsOf(store, term, AS_GML);
  if (isPoint && gml.length === 1 && gml[0].termType === 'Literal') {
    return { termType: 'Point', gml: gml[0] };
  }
  return term;
}

export function readEvent(rdfEvent) {
  try {
    const store = new Store(rdfEvent?.quads ?? []);
    const envs = subjectsOf(store, CE_ID);
    if (envs.length !== 1) return { ok: false, detail: `expected one subject of ce:id, found ${envs.length}` };
    const roots = subjectsOf(store, OBJECT_ID);
    if (roots.length !== 1) {
      return { ok: false, detail: `expected one subject of generiek:lokaleIdentificator, found ${roots.length}` };
    }
    const env = envs[0];
    const root = roots[0];
    const parts = {
      ceId: one(store, env, CE_ID, 'ce:id'),
      time: one(store, env, CE_TIME, 'ce:time'),
      type: one(store, env, CE_TYPE, 'ce:type'),
      objectId: one(store, root, OBJECT_ID, 'generiek:lokaleIdentificator'),
    };
    const missing = Object.values(parts).find((p) => p.detail);
    if (missing) return { ok: false, detail: missing.detail };
    const fields = Object.fromEntries(Object.entries(parts).map(([k, p]) => [k, p.value]));
    // Optional here: a missing versieId is reported by the process, not the accessor. More than one is invalid.
    const versieIds = objectsOf(store, root, VERSIE_ID);
    if (versieIds.length > 1) {
      return { ok: false, detail: `expected at most one generiek:versieIdentificator, found ${versieIds.length}` };
    }
    fields.versieId = versieIds[0]?.value ?? null;
    // Optional: only present when an envelope context maps basisregisterseventtype.
    const eventTypes = objectsOf(store, env, EVENTTYPE);
    fields.eventType = eventTypes.length ? eventTypes[0].value : null;

    const invloed = objectsOf(store, root, INVLOED)[0]?.value;
    fields.invloed = invloed === 'true' ? true : invloed === 'false' ? false : null;
    fields.categorie = objectsOf(store, root, CATEGORIE)[0]?.value ?? null;
    const corrigeert = objectsOf(store, root, CORRIGEERT)[0];
    fields.corrigeertVersieId = (corrigeert && objectsOf(store, corrigeert, CORRIGEERT_VERSIE_ID)[0]?.value) ?? null;

    fields.attributes = objectsOf(store, root, ATTRIBUTEN).map((node) => {
      const types = objectsOf(store, node, RDF_TYPE);
      return {
        cls: types.length ? types[0].value : null,
        oude: objectsOf(store, node, OUDE).map((t) => toValue(store, t)),
        foute: objectsOf(store, node, FOUTIEVE).map((t) => toValue(store, t)),
        nieuwe: objectsOf(store, node, NIEUWE).map((t) => toValue(store, t)),
      };
    });
    return { ok: true, fields };
  } catch (e) {
    return { ok: false, detail: `cannot read event: ${e.message}` };
  }
}
