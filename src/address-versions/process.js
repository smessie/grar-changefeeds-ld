// Orchestrator: apply per-event RDF (RdfEvent from src/event-rdf.js) in ascending ce:id order,
// with resume, backfill from history and versieId collision reporting.
import { applyEvent, kindOf, isCorrection, CATEGORIES, effectiveVersieId, REPORT, TRANSFORM_SKIPPED_DETAIL } from './rules.js';
import { readEvent, readCeId, readEnvelope } from './event-fields.js';
import { MAPPING } from './mapping.js';
import { PREFIXES } from './prefixes.js';

const CF = PREFIXES.cf;
const ID_PATTERN = /^\d+$/;
// ISO-8601 date-time with offset, optional fractional seconds (versieId and CloudEvents time).
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:\d{2}|Z)$/;
const INVALID_IRI = ':invalid-iri';

const isNumeric = (v) => typeof v === 'string' && ID_PATTERN.test(v);
const notDateTime = (label, v) => `${label} ${JSON.stringify(v)} is not an ISO-8601 date-time with offset`;

// Why the fields cannot be applied, or null. Every value checked here ends up in a member IRI or literal.
function formatDetail(fields) {
  if (!isNumeric(fields.ceId)) return `ce:id ${JSON.stringify(fields.ceId)} is not numeric`;
  if (!isNumeric(fields.objectId)) {
    return `generiek:lokaleIdentificator ${JSON.stringify(fields.objectId)} is not numeric`;
  }
  // ce:time first: a correction without a versieId takes its ce:time as versieId.
  if (!DATE_TIME.test(fields.time)) return notDateTime('ce:time', fields.time);
  if (fields.versieId === null) return 'missing generiek:versieIdentificator';
  if (!DATE_TIME.test(fields.versieId)) return notDateTime('generiek:versieIdentificator', fields.versieId);
  if (isCorrection(fields.type)) {
    if (!CATEGORIES.includes(fields.categorie)) {
      return `cf:correctieCategorie ${JSON.stringify(fields.categorie)} is not ${CATEGORIES.join(' or ')}`;
    }
    // Becomes the prov:wasRevisionOf IRI of a content correction.
    if (fields.corrigeertVersieId === null) return 'missing cf:corrigeertVersieId';
    if (!DATE_TIME.test(fields.corrigeertVersieId)) return notDateTime('cf:corrigeertVersieId', fields.corrigeertVersieId);
  }
  return null;
}

// Classifies one RdfEvent: { fields } when it can be applied, else { report, ceId }
// (and final: true for an event that can never be applied, so it is marked processed).
function inspect(rdfEvent) {
  if (rdfEvent?.error) {
    const ceId = rdfEvent.sourceId ? rdfEvent.sourceId : null;
    return { report: { kind: REPORT.invalidId, ceId, objectId: null, detail: `conversion failed: ${rdfEvent.error}` } };
  }
  if (rdfEvent?.annulled) {
    const ceId = readCeId(rdfEvent);
    return {
      final: true,
      ceId,
      report: { kind: REPORT.eventAnnulled, ceId, objectId: null, detail: 'data is null; event annulled' },
    };
  }
  const { ceId: envelopeId, type, dataschema } = readEnvelope(rdfEvent);
  // A correction.transform carries no objectId: skip it before reading the address fields.
  if (isCorrection(type) && kindOf(type) === 'transform') {
    return {
      final: true,
      ceId: envelopeId,
      report: { kind: REPORT.transformSkipped, ceId: envelopeId, objectId: null, detail: TRANSFORM_SKIPPED_DETAIL },
    };
  }
  if (rdfEvent?.via === null) {
    const ceId = readCeId(rdfEvent);
    const warnings = rdfEvent.warnings ?? [];
    const failed = warnings.length > 0;
    return {
      // A failed lookup may succeed later, and an address event with a dataschema may get a context from an
      // updated config: only the rest is final.
      final: !failed && !(dataschema && kindOf(type) !== null),
      ceId,
      report: {
        kind: REPORT.noPayloadContext,
        ceId,
        objectId: null,
        detail: failed
          ? `payload context lookup failed: ${warnings.join('; ')}`
          : 'no payload context for this dataschema',
      },
    };
  }
  const read = readEvent(rdfEvent);
  if (!read.ok) {
    return { report: { kind: REPORT.invalidId, ceId: readCeId(rdfEvent), objectId: null, detail: read.detail } };
  }
  if (isCorrection(read.fields.type)) read.fields.versieId = effectiveVersieId(read.fields);
  const detail = formatDetail(read.fields);
  if (detail) {
    const { ceId, objectId } = read.fields;
    return { report: { kind: REPORT.invalidId, ceId, objectId: isNumeric(objectId) ? objectId : null, detail } };
  }
  return { fields: read.fields };
}

// Valid events of a list, as { rdf, fields }, in ascending ce:id order.
function validSorted(rdfEvents) {
  const out = [];
  for (const rdf of rdfEvents) {
    const { fields } = inspect(rdf);
    if (fields) out.push({ rdf, fields });
  }
  return out.sort((a, b) => Number(a.fields.ceId) - Number(b.fields.ceId));
}

// What the payload conversion dropped, plus attributes of an unknown class:
// { skip: Set<classIri>, invalid: naam[], unmapped: (naam | classIri)[] }.
function droppedOf(rdf, fields) {
  const skip = new Set();
  const invalid = [];
  const unmapped = new Set();
  for (const entry of rdf.dropped ?? []) {
    if (entry.startsWith('naam:')) unmapped.add(entry.slice('naam:'.length));
    else if (entry.endsWith(INVALID_IRI)) {
      const naam = entry.slice(0, -INVALID_IRI.length);
      skip.add(CF + naam);
      invalid.push(naam);
    }
  }
  for (const { cls } of fields.attributes) {
    if (cls !== null && !Object.hasOwn(MAPPING, cls)) unmapped.add(cls);
  }
  return { skip, invalid, unmapped: [...unmapped] };
}

// The history-start report for the history of one address, or null.
// Events that cannot be applied are ignored; a history that is already fully processed is not reported again.
export function historyStartReport(rdfEvents, objectId, isProcessed) {
  const sorted = validSorted(rdfEvents);
  if (sorted.length === 0 || sorted.every((e) => isProcessed(e.fields.ceId))) return null;
  const first = sorted[0].fields;
  if (kindOf(first.type) === 'create') return null;
  return {
    kind: REPORT.historyStart,
    ceId: first.ceId,
    objectId: String(objectId),
    detail: `history starts with ${first.type}, not a create`,
  };
}

export async function processEvents(
  store,
  rdfEvents,
  { runId, loadHistory, bootstrap = false, repair: repairOn = false } = {},
) {
  const counts = { applied: 0, skipped: 0, alreadyProcessed: 0, members: 0 };
  const histories = new Map();

  const reportNow = (report) => store.transaction(() => store.addReport(runId, report));

  // An event that cannot be applied. Only a final event with a numeric ce:id is marked processed
  // (like an unsupported event); the rest stay unprocessed.
  const reject = ({ report, final, ceId }) => {
    if (!final || !isNumeric(ceId)) {
      reportNow(report);
      return;
    }
    if (store.isProcessed(ceId)) {
      counts.alreadyProcessed++;
      return;
    }
    store.transaction(() => {
      store.addReport(runId, report);
      store.markProcessed(ceId, runId);
    });
    counts.skipped++;
  };

  // Apply one valid event on prev and write its member, reports and processed mark (no state).
  // Call inside a transaction.
  const commit = ({ rdf, fields }, prev) => {
    const { ceId, objectId } = fields;
    const dropped = droppedOf(rdf, fields);
    const result = applyEvent(prev, fields, { skip: dropped.skip });
    const reports = [...result.reports];
    if (result.member) {
      const old = store.putMember(result.member, runId);
      if (old && old.ceId !== result.member.ceId) {
        reports.push({
          kind: REPORT.versieIdCollision,
          ceId,
          objectId,
          detail: `${result.member.puri} already written by event ${old.ceId}; replaced by event ${result.member.ceId}`,
        });
      }
      for (const naam of dropped.invalid) {
        reports.push({ kind: REPORT.invalidValue, ceId, objectId, detail: `values not applied: ${naam}` });
      }
      if (dropped.unmapped.length > 0) {
        reports.push({
          kind: REPORT.unmappedAttribute,
          ceId,
          objectId,
          detail: `unmapped attributes: ${dropped.unmapped.join(', ')}`,
        });
      }
      counts.members++;
    }
    for (const r of reports) store.addReport(runId, r);
    // An unknown object may become known later (full history, --bootstrap): keep it unprocessed.
    const unknownOnly = result.skipped && result.reports.every((r) => r.kind === REPORT.unknownObject);
    if (!unknownOnly) store.markProcessed(ceId, runId);
    if (result.skipped) counts.skipped++;
    else counts.applied++;
    return result;
  };

  // Skip processed ids and apply one valid event (synchronous store work only).
  const applyOne = ({ rdf, fields }) => {
    const { ceId, objectId } = fields;
    if (store.isProcessed(ceId)) {
      counts.alreadyProcessed++;
      return;
    }
    const last = store.lastCeId(objectId);
    if (last !== null && Number(ceId) < last) {
      // Applying an older event on newer state would corrupt it; leave it unprocessed.
      reportNow({
        kind: REPORT.outOfOrder,
        ceId,
        objectId,
        detail: `event ${ceId} is older than event ${last}, already applied to this address`,
      });
      counts.skipped++;
      return;
    }
    store.transaction(() => {
      const prev = store.getState(objectId);
      const result = commit({ rdf, fields }, prev);
      if (result.state !== prev && result.state) store.putState(objectId, result.state, ceId);
    });
  };

  // The history of an address as RdfEvent[], loaded at most once per run (shared by backfill and
  // repair); null when loading failed, which is reported once.
  const historyOf = async (objectId, ceId) => {
    if (!histories.has(objectId)) {
      let history = null;
      try {
        history = await loadHistory(objectId);
      } catch (err) {
        reportNow({
          kind: REPORT.backfillFailed,
          ceId,
          objectId,
          detail: `history fetch failed: ${err?.message ?? err}`,
        });
      }
      histories.set(objectId, { history, backfilled: false });
    }
    return histories.get(objectId).history;
  };

  const backfill = async ({ fields }) => {
    const { objectId, ceId } = fields;
    const history = await historyOf(objectId, ceId);
    const entry = histories.get(objectId);
    if (history === null || entry.backfilled) return;
    entry.backfilled = true;
    const start = historyStartReport(history, objectId, store.isProcessed);
    if (start) reportNow(start);
    for (const h of validSorted(history)) {
      if (Number(h.fields.ceId) >= Number(ceId)) break;
      if (h.fields.objectId !== objectId || store.isProcessed(h.fields.ceId)) continue;
      applyOne(h);
    }
  };

  // --repair: an update whose oudeWaarde does not match the state of a live, known address rebuilds
  // that state from the history (replayed from null), writes the missed versions, then is applied as usual.
  const repair = async ({ rdf, fields }) => {
    const { objectId, ceId } = fields;
    const prev = store.getState(objectId);
    if (prev === null || prev.deleted) return;
    const last = store.lastCeId(objectId);
    if (last !== null && Number(ceId) < last) return;
    const dry = applyEvent(prev, fields, { skip: droppedOf(rdf, fields).skip });
    const mismatches = dry.reports.filter((r) => r.kind === REPORT.oudeWaardeMismatch);
    if (mismatches.length === 0) return;
    const history = await historyOf(objectId, ceId);
    if (history === null) return;

    let state = null;
    let lastReplayed = null;
    const replayed = [];
    for (const h of validSorted(history)) {
      if (Number(h.fields.ceId) >= Number(ceId)) break;
      if (h.fields.objectId !== objectId) continue;
      const before = state;
      state = applyEvent(state, h.fields, { skip: droppedOf(h.rdf, h.fields).skip }).state;
      lastReplayed = h.fields.ceId;
      replayed.push({ event: h, before });
    }
    if (state === null) {
      reportNow({
        kind: REPORT.backfillFailed,
        ceId,
        objectId,
        detail: `history gives no state before event ${ceId}`,
      });
      return;
    }

    store.transaction(() => {
      for (const r of mismatches) store.addReport(runId, r);
    });
    let written = 0;
    for (const { event, before } of replayed) {
      if (store.isProcessed(event.fields.ceId)) continue;
      store.transaction(() => {
        if (commit(event, before).member) written++;
      });
    }
    store.transaction(() => {
      const stored = store.lastCeId(objectId);
      store.putState(objectId, state, stored === null ? lastReplayed : Math.max(stored, Number(lastReplayed)));
      store.addReport(runId, {
        kind: REPORT.stateRepaired,
        ceId,
        objectId,
        detail: `state rebuilt from history; ${written} missed events written`,
      });
    });
  };

  const valid = [];
  for (const rdf of rdfEvents) {
    const checked = inspect(rdf);
    if (checked.fields) valid.push({ rdf, fields: checked.fields });
    else reject(checked);
  }
  valid.sort((a, b) => Number(a.fields.ceId) - Number(b.fields.ceId));

  for (const event of valid) {
    const kind = kindOf(event.fields.type);
    if (
      bootstrap &&
      loadHistory &&
      (kind === 'update' || kind === 'delete') &&
      !store.isProcessed(event.fields.ceId) &&
      store.getState(event.fields.objectId) === null
    ) {
      await backfill(event);
    }
    if (repairOn && loadHistory && kind === 'update' && !store.isProcessed(event.fields.ceId)) {
      await repair(event);
    }
    applyOne(event);
  }
  return counts;
}
