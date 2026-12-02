import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { openStore } from '../src/address-versions/store.js';
import { processEvents, historyStartReport } from '../src/address-versions/process.js';

const load = (f) => JSON.parse(readFileSync(new URL(`../fixtures/${f}`, import.meta.url), 'utf8'));
const history = load('staging-adres-200357-history.json');
const edge = load('adres-edge.json');

const snapshot = (store) =>
  [...store.members({ all: true })].map((m) => ({ puri: m.puri, attrs: m.attrs }));

const run = async (events, opts = {}, store = openStore()) => {
  const runId = store.startRun();
  const result = await processEvents(store, events, { runId, ...opts });
  return { store, runId, result };
};

const update = (id, versieId, objectId = '9') => ({
  id: String(id),
  time: '2024-01-01T00:00:00Z',
  type: 'basisregisters.address.update.v1',
  basisregisterseventtype: 'AddressWasCorrected',
  data: { objectId, versieId, attributen: [{ naam: 'huisnummer', oudeWaarde: null, nieuweWaarde: String(id) }] },
});

test('the whole history gives 31 members and no reports', async () => {
  const { store, runId, result } = await run(history);
  assert.strictEqual(result.members, 31);
  assert.deepStrictEqual(store.reports(runId), []);
  assert.strictEqual(store.getState('200357').versieId, '2026-12-01T09:57:13+01:00');
});

test('order does not matter', async () => {
  const a = await run(history);
  const shuffled = [...history].sort((x, y) => ((Number(x.id) * 7919) % 31) - ((Number(y.id) * 7919) % 31));
  assert.notDeepStrictEqual(shuffled.map((e) => e.id), history.map((e) => e.id));
  const b = await run(shuffled);
  assert.deepStrictEqual(snapshot(b.store), snapshot(a.store));
});

test('rerun skips processed ids', async () => {
  const { store } = await run(history);
  const { result } = await run(history, {}, store);
  assert.strictEqual(result.alreadyProcessed, 31);
  assert.strictEqual(result.members, 0);
  assert.strictEqual(snapshot(store).length, 31);
});

test('duplicate ids in one call are applied once', async () => {
  const { result } = await run([history[0], history[0]]);
  assert.strictEqual(result.members, 1);
  assert.strictEqual(result.alreadyProcessed, 1);
});

test('backfill from history', async () => {
  const last = history.at(-1);
  assert.strictEqual(last.id, '5920107');
  let calls = 0;
  const loadHistory = async () => {
    calls++;
    return history;
  };
  const { store, runId, result } = await run([last], { loadHistory });
  assert.strictEqual(result.members, 31);
  assert.strictEqual(calls, 1);
  assert.deepStrictEqual(store.reports(runId), []);
  assert.strictEqual(snapshot(store).length, 31);

  const none = await run([last]);
  assert.strictEqual(none.result.members, 0);
  assert.deepStrictEqual(none.store.reports(none.runId).map((r) => r.kind), ['unknown-object']);
});

test('backfill failure reports and carries on', async () => {
  const other = { ...history[0], id: '9999999', data: { ...history[0].data, objectId: '777' } };
  const loadHistory = async () => {
    throw new Error('boom');
  };
  const { store, runId, result } = await run([history.at(-1), other], { loadHistory });
  const kinds = store.reports(runId).map((r) => r.kind);
  assert.ok(kinds.includes('backfill-failed'));
  assert.ok(kinds.includes('unknown-object'));
  assert.strictEqual(result.members, 1);
});

test('history not starting with a create is reported', async () => {
  const { store, runId } = await run([history.at(-1)], { loadHistory: async () => history.slice(1) });
  assert.ok(store.reports(runId).some((r) => r.kind === 'history-not-starting-with-create'));
});

const SAME = '2024-02-02T00:00:00+01:00';
test('versieId collision', async () => {
  const { store, runId } = await run([history[0], update(2, SAME), update(3, SAME)].map((e, i) =>
    i === 0 ? { ...e, id: '1', data: { ...e.data, objectId: '9' } } : e));
  const rows = [...store.members({ all: true })].filter((m) => m.versieId === SAME);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].ceId, '3');
  const collisions = store.reports(runId).filter((r) => r.kind === 'versieId-collision');
  assert.strictEqual(collisions.length, 1);
  assert.match(collisions[0].detail, /by event 2\b/);
  assert.match(collisions[0].detail, /by event 3\b/);
});

test('invalid ids', async () => {
  const { store, runId, result } = await run(edge);
  assert.deepStrictEqual(store.reports(runId).map((r) => r.kind), ['invalid-id', 'invalid-id']);
  assert.strictEqual(result.applied, 0);
  assert.strictEqual(store.isProcessed(1), false);
});

test('events without data.objectId or versieId are invalid', async () => {
  const bad = [{ id: '5', type: 'basisregisters.address.update.v1' }, { id: '6', data: { objectId: '1' } }];
  const { store, runId } = await run(bad);
  assert.deepStrictEqual(store.reports(runId).map((r) => r.kind), ['invalid-id', 'invalid-id']);
});

test('unsafe objectId or versieId are invalid and not applied', async () => {
  const bad = [
    update(7, '2024-01-01T00:00:00Z', '1>x'),
    update(8, 'x y'),
  ];
  const { store, runId, result } = await run(bad);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['invalid-id', 'invalid-id']);
  assert.match(reports[0].detail, /objectId/);
  assert.match(reports[1].detail, /versieId/);
  assert.strictEqual(result.applied, 0);
  assert.strictEqual([...store.members({ all: true })].length, 0);
});

test('last event first without loadHistory, then the full history', async () => {
  const last = history.at(-1);
  const { store } = await run([last]);
  assert.strictEqual(store.isProcessed(last.id), false);
  const { result } = await run(history, {}, store);
  assert.strictEqual(result.members, 31);
  assert.strictEqual(snapshot(store).length, 31);
  assert.strictEqual(store.getState('200357').versieId, '2026-12-01T09:57:13+01:00');
});

test('a failed backfill is retried in a later call', async () => {
  const last = history.at(-1);
  const { store } = await run([last], {
    loadHistory: async () => {
      throw new Error('boom');
    },
  });
  assert.strictEqual(store.isProcessed(last.id), false);
  const { runId, result } = await run([last], { loadHistory: async () => history }, store);
  assert.strictEqual(result.members, 31);
  assert.deepStrictEqual(store.reports(runId), []);
  assert.strictEqual(snapshot(store).length, 31);
});

test('an event older than the stored state is out-of-order, skipped and not marked processed', async () => {
  const missing = history[5];
  const { store } = await run(history.filter((e) => e !== missing));
  const before = store.getState('200357');
  const { runId, result } = await run([missing], {}, store);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['out-of-order']);
  assert.strictEqual(reports[0].ceId, missing.id);
  assert.strictEqual(result.members, 0);
  assert.strictEqual(result.skipped, 1);
  assert.strictEqual(store.isProcessed(missing.id), false);
  assert.deepStrictEqual(store.getState('200357'), before);
});

const create = (attributen) => ({
  ...history[0],
  id: '1',
  data: { ...history[0].data, objectId: '9', attributen },
});

test('mapped values that cannot be written are reported as invalid-value', async () => {
  const { store, runId, result } = await run([
    create([
      { naam: 'huisnummer', oudeWaarde: null, nieuweWaarde: 5 },
      { naam: 'status', oudeWaarde: null, nieuweWaarde: 'javascript:x' },
      { naam: 'busnummer', oudeWaarde: null, nieuweWaarde: 'A' },
    ]),
  ]);
  assert.strictEqual(result.members, 1);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['invalid-value']);
  assert.strictEqual(reports[0].ceId, '1');
  assert.strictEqual(reports[0].objectId, '9');
  assert.match(reports[0].detail, /huisnummer, status$/);
});

test('attributes without a mapping are reported as unmapped-attribute', async () => {
  const { store, runId } = await run([
    create([
      { naam: 'huisnummer', oudeWaarde: null, nieuweWaarde: '1' },
      { naam: 'foo', oudeWaarde: null, nieuweWaarde: 'bar' },
    ]),
  ]);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['unmapped-attribute']);
  assert.match(reports[0].detail, /\bfoo\b/);
});

test('events without a valid time or basisregisterseventtype are invalid, not thrown', async () => {
  const variant = (id, change) => {
    const e = structuredClone(history[0]);
    e.id = String(id);
    e.data.objectId = String(id);
    change(e);
    return e;
  };
  const noTime = variant(10, (e) => delete e.time);
  const badTime = variant(11, (e) => (e.time = 'yesterday'));
  const noType = variant(12, (e) => delete e.basisregisterseventtype);
  const emptyType = variant(13, (e) => (e.basisregisterseventtype = ''));
  const fractional = variant(14, (e) => (e.time = '2023-11-01T16:49:45.1702437+01:00'));
  const { store, runId, result } = await run([noTime, badTime, noType, emptyType, fractional]);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['invalid-id', 'invalid-id', 'invalid-id', 'invalid-id']);
  assert.match(reports[0].detail, /time/);
  assert.match(reports[1].detail, /time/);
  assert.match(reports[2].detail, /basisregisterseventtype/);
  assert.match(reports[3].detail, /basisregisterseventtype/);
  assert.strictEqual(result.members, 1);
});

test('historyStartReport ignores invalid ids and fully processed histories', () => {
  const store = openStore();
  const tail = history.slice(1);
  const withJunk = [{ ...history[0], id: 'x' }, ...tail];
  const report = historyStartReport(withJunk, '200357', store.isProcessed);
  assert.strictEqual(report.kind, 'history-not-starting-with-create');
  assert.strictEqual(report.ceId, tail[0].id);
  assert.strictEqual(historyStartReport(history, '200357', store.isProcessed), null);
  const runId = store.startRun();
  for (const e of tail) store.markProcessed(e.id, runId);
  assert.strictEqual(historyStartReport(withJunk, '200357', store.isProcessed), null);
  store.close();
});
