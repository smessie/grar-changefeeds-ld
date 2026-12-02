import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { openStore } from '../src/address-versions/store.js';
import { processEvents } from '../src/address-versions/process.js';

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
  assert.match(collisions[0].detail, /2/);
  assert.match(collisions[0].detail, /3/);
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
