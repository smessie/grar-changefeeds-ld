// Pure merge rules: fold GRAR address change events into full address versions.
// No I/O; inputs are never mutated.
import { isDeepStrictEqual } from 'node:util';

const ADDRESS_PREFIX = 'basisregisters.address.';
const ID_BASE = 'https://data.vlaanderen.be/id/adres';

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
});

export function eventKind(event) {
  const type = event?.type;
  if (typeof type !== 'string' || !type.startsWith(ADDRESS_PREFIX)) return null;
  return type.split('.')[2] ?? null;
}

export const basePuri = (objectId) => `${ID_BASE}/${objectId}`;
export const versionPuri = (objectId, versieId) => `${ID_BASE}/${objectId}/${versieId}`;

function member(event, attrs, tombstone) {
  const { objectId, versieId } = event.data;
  return {
    puri: versionPuri(objectId, versieId),
    objectId,
    versieId,
    ceId: event.id,
    time: event.time,
    eventType: event.basisregisterseventtype,
    tombstone,
    attrs: structuredClone(attrs),
  };
}

export function applyEvent(prev, event) {
  const kind = eventKind(event);
  const objectId = event?.data?.objectId ?? null;
  const ceId = event?.id;
  const report = (k, detail) => ({ kind: k, ceId, objectId, detail });
  const skip = (k, detail) => ({
    state: prev,
    member: null,
    reports: [report(k, detail)],
    skipped: true,
  });

  if (kind === null) return skip(REPORT.unsupportedObject, `unsupported event type ${event?.type}`);
  if (kind === 'transform') return skip(REPORT.transformSkipped, 'transform events are not applied');
  const attributen = event.data?.attributen ?? [];
  const versieId = event.data?.versieId;

  if (kind === 'create') {
    const reports = [];
    if (prev && !prev.deleted) {
      reports.push(report(REPORT.createOnExisting, 'create on a live address; state replaced'));
    }
    const attrs = {};
    for (const { naam, nieuweWaarde } of attributen) {
      if (nieuweWaarde !== null && nieuweWaarde !== undefined) attrs[naam] = structuredClone(nieuweWaarde);
    }
    return {
      state: { attrs, deleted: false, versieId },
      member: member(event, attrs, false),
      reports,
      skipped: false,
    };
  }

  if (kind === 'update' || kind === 'delete') {
    if (prev === null || prev === undefined) {
      return { ...skip(REPORT.unknownObject, `${kind} on an unknown address`), state: null };
    }
    if (prev.deleted) {
      return kind === 'update'
        ? skip(REPORT.updateAfterDelete, 'update on a deleted address')
        : skip(REPORT.deleteAfterDelete, 'delete on a deleted address');
    }
    if (kind === 'delete') {
      return {
        state: { attrs: {}, deleted: true, versieId },
        member: member(event, {}, true),
        reports: [],
        skipped: false,
      };
    }
    const attrs = structuredClone(prev.attrs);
    const reports = [];
    for (const { naam, oudeWaarde, nieuweWaarde } of attributen) {
      const current = Object.hasOwn(attrs, naam) ? attrs[naam] : null;
      if (!isDeepStrictEqual(current, oudeWaarde ?? null)) {
        reports.push(
          report(
            REPORT.oudeWaardeMismatch,
            `${naam}: expected ${JSON.stringify(oudeWaarde ?? null)}, current ${JSON.stringify(current)}`,
          ),
        );
      }
      if (nieuweWaarde === null || nieuweWaarde === undefined) delete attrs[naam];
      else attrs[naam] = structuredClone(nieuweWaarde);
    }
    return {
      state: { attrs, deleted: false, versieId },
      member: member(event, attrs, false),
      reports,
      skipped: false,
    };
  }

  return skip(REPORT.unsupportedObject, `unsupported event kind ${kind}`);
}
