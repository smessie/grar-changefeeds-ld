// Orchestrator: apply change events in ascending id order, with resume,
// backfill from history and versieId collision reporting.
import { applyEvent, eventKind, REPORT } from './rules.js';
import { unmappedAttributes } from './member.js';

const ID_PATTERN = /^\d+$/;
const VERSIE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:\d{2}|Z)$/;

function invalidDetail(event) {
  if (typeof event?.id !== 'string' || !ID_PATTERN.test(event.id)) {
    return `event id ${JSON.stringify(event?.id)} is not numeric`;
  }
  if (!event.data) return 'event has no data';
  if (!event.data.objectId) return 'event has no data.objectId';
  if (!event.data.versieId) return 'event has no data.versieId';
  if (typeof event.data.objectId !== 'string' || !ID_PATTERN.test(event.data.objectId)) {
    return `data.objectId ${JSON.stringify(event.data.objectId)} is not numeric`;
  }
  if (typeof event.data.versieId !== 'string' || !VERSIE_PATTERN.test(event.data.versieId)) {
    return `data.versieId ${JSON.stringify(event.data.versieId)} is not an ISO-8601 date-time with offset`;
  }
  return null;
}

const byId = (a, b) => Number(a.id) - Number(b.id);

export async function processEvents(store, events, { runId, loadHistory } = {}) {
  const counts = { applied: 0, skipped: 0, alreadyProcessed: 0, members: 0 };
  const histories = new Map();

  const reportNow = (report) => store.transaction(() => store.addReport(runId, report));

  // Validate, skip processed ids, and apply one event (synchronous store work only).
  const applyOne = (event) => {
    const detail = invalidDetail(event);
    if (detail) {
      reportNow({
        kind: REPORT.invalidId,
        ceId: event?.id === undefined ? null : String(event.id),
        objectId: event?.data?.objectId ?? null,
        detail,
      });
      return;
    }
    if (store.isProcessed(event.id)) {
      counts.alreadyProcessed++;
      return;
    }
    store.transaction(() => {
      const prev = store.getState(event.data.objectId);
      const result = applyEvent(prev, event);
      const reports = [...result.reports];
      if (result.state !== prev && result.state) store.putState(event.data.objectId, result.state);
      if (result.member) {
        const old = store.putMember(result.member, runId);
        if (old && old.ceId !== result.member.ceId) {
          reports.push({
            kind: REPORT.versieIdCollision,
            ceId: event.id,
            objectId: event.data.objectId,
            detail: `${result.member.puri} already written by event ${old.ceId}; replaced by event ${result.member.ceId}`,
          });
        }
        const unmapped = unmappedAttributes(result.member.attrs);
        if (unmapped.length > 0) {
          reports.push({
            kind: REPORT.unmappedAttribute,
            ceId: event.id,
            objectId: event.data.objectId,
            detail: `unmapped attributes: ${unmapped.join(', ')}`,
          });
        }
        counts.members++;
      }
      for (const r of reports) store.addReport(runId, r);
      store.markProcessed(event.id, runId);
      if (result.skipped) counts.skipped++;
      else counts.applied++;
    });
  };

  const backfill = async (event) => {
    const objectId = event.data.objectId;
    if (histories.has(objectId)) return;
    histories.set(objectId, true);
    let history;
    try {
      history = await loadHistory(objectId);
    } catch (err) {
      reportNow({
        kind: REPORT.backfillFailed,
        ceId: event.id,
        objectId,
        detail: `history fetch failed: ${err?.message ?? err}`,
      });
      return;
    }
    const sorted = [...history].filter((e) => !invalidDetail(e)).sort(byId);
    if (sorted.length > 0 && eventKind(sorted[0]) !== 'create') {
      reportNow({
        kind: REPORT.historyStart,
        ceId: sorted[0].id,
        objectId,
        detail: `history starts with ${sorted[0].type}, not a create`,
      });
    }
    for (const h of sorted) {
      if (Number(h.id) >= Number(event.id)) break;
      if (h.data.objectId !== objectId || store.isProcessed(h.id)) continue;
      applyOne(h);
    }
  };

  const valid = [];
  for (const event of events) {
    if (invalidDetail(event)) applyOne(event);
    else valid.push(event);
  }
  valid.sort(byId);

  for (const event of valid) {
    const kind = eventKind(event);
    if (
      loadHistory &&
      (kind === 'update' || kind === 'delete') &&
      !store.isProcessed(event.id) &&
      store.getState(event.data.objectId) === null
    ) {
      await backfill(event);
    }
    applyOne(event);
  }
  return counts;
}
