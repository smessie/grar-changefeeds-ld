import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { Writer } from 'n3';
import { openStore } from '../src/address-versions/store.js';
import { processEvents, historyStartReport } from '../src/address-versions/process.js';
import { eventsToRdf } from '../src/event-rdf.js';
import { createResolver } from '../src/discover.js';
import { ADRES_SCHEMA } from '../src/simulate.js';
import { loadJson } from '../src/rdf.js';

const load = (f) => JSON.parse(readFileSync(new URL(`../fixtures/${f}`, import.meta.url), 'utf8'));
const historyJson = load('staging-adres-200357-history.json');
const edgeJson = load('adres-edge.json');
const history = await eventsToRdf(historyJson);
const edge = await eventsToRdf(edgeJson);

const sortedNt = (quads) => new Writer({ format: 'N-Triples' }).quadsToString(quads).split('\n').sort();
const snapshot = (store) =>
  [...store.members({ all: true })].map((m) => ({ puri: m.puri, quads: sortedNt(m.quads) }));

const run = async (events, opts = {}, store = openStore()) => {
  const runId = store.startRun();
  const result = await processEvents(store, events, { runId, ...opts });
  return { store, runId, result };
};

const NAAMRUIMTE = 'https://data.vlaanderen.be/id/adres';
const update = (id, versieId, objectId = '9') => ({
  id: String(id),
  time: '2024-01-01T00:00:00Z',
  type: 'basisregisters.address.update.v1',
  dataschema: ADRES_SCHEMA,
  basisregisterseventtype: 'AddressWasCorrected',
  data: {
    objectId,
    naamruimte: NAAMRUIMTE,
    versieId,
    attributen: [{ naam: 'huisnummer', oudeWaarde: null, nieuweWaarde: String(id) }],
  },
});

test('the whole history gives 31 members and no reports', async () => {
  const { store, runId, result } = await run(history);
  assert.strictEqual(result.members, 31);
  assert.deepStrictEqual(store.reports(runId), []);
  assert.strictEqual(store.getState('200357').versieId, '2026-12-01T09:57:13+01:00');
});

test('order does not matter', async () => {
  const a = await run(history);
  const key = (e) => (Number(e.sourceId) * 7919) % 31;
  const shuffled = [...history].sort((x, y) => key(x) - key(y));
  assert.notDeepStrictEqual(shuffled.map((e) => e.sourceId), history.map((e) => e.sourceId));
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
  assert.strictEqual(last.sourceId, '5920107');
  let calls = 0;
  const loadHistory = async () => {
    calls++;
    return history;
  };
  const { store, runId, result } = await run([last], { bootstrap: true, loadHistory });
  assert.strictEqual(result.members, 31);
  assert.strictEqual(calls, 1);
  assert.deepStrictEqual(store.reports(runId), []);
  assert.strictEqual(snapshot(store).length, 31);

  const none = await run([last]);
  assert.strictEqual(none.result.members, 0);
  assert.deepStrictEqual(none.store.reports(none.runId).map((r) => r.kind), ['unknown-object']);
});

test('backfill failure reports and carries on', async () => {
  const [other] = await eventsToRdf([
    { ...historyJson[0], id: '9999999', data: { ...historyJson[0].data, objectId: '777' } },
  ]);
  const loadHistory = async () => {
    throw new Error('boom');
  };
  const { store, runId, result } = await run([history.at(-1), other], { bootstrap: true, loadHistory });
  const kinds = store.reports(runId).map((r) => r.kind);
  assert.ok(kinds.includes('backfill-failed'));
  assert.ok(kinds.includes('unknown-object'));
  assert.strictEqual(result.members, 1);
});

test('history not starting with a create is reported', async () => {
  const { store, runId } = await run([history.at(-1)], {
    bootstrap: true,
    loadHistory: async () => history.slice(1),
  });
  const report = store.reports(runId).find((r) => r.kind === 'history-not-starting-with-create');
  assert.ok(report);
  assert.match(report.detail, /^history starts with basisregisters\.address\.\w+\.v1, not a create$/);
});

const SAME = '2024-02-02T00:00:00+01:00';
test('versieId collision', async () => {
  const first = { ...historyJson[0], id: '1', data: { ...historyJson[0].data, objectId: '9' } };
  const { store, runId } = await run(await eventsToRdf([first, update(2, SAME), update(3, SAME)]));
  const rows = [...store.members({ all: true })].filter((m) => m.versieId === SAME);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].ceId, '3');
  const collisions = store.reports(runId).filter((r) => r.kind === 'versieId-collision');
  assert.strictEqual(collisions.length, 1);
  assert.match(collisions[0].detail, /by event 2\b/);
  assert.match(collisions[0].detail, /by event 3\b/);
});

test('invalid ids', async () => {
  // edge-1 has a known schema but a non-numeric id; edge-2's schema has no payload context.
  const { store, runId, result } = await run(edge);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['invalid-id', 'no-payload-context']);
  assert.match(reports[0].detail, /ce:id "edge-1" is not numeric/);
  assert.strictEqual(result.applied, 0);
  assert.strictEqual(store.isProcessed(1), false);
});

test('edge-2 without a payload context gives no-payload-context', async () => {
  const [edge2] = await eventsToRdf([edgeJson[1]], { resolve: createResolver({ config: { baseDir: '.', envelope: [], payload: {} } }) });
  assert.strictEqual(edge2.via, null);
  const { store, runId, result } = await run([edge2]);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['no-payload-context']);
  assert.strictEqual(reports[0].detail, 'no payload context for this dataschema');
  assert.strictEqual(reports[0].ceId, 'edge-2');
  assert.strictEqual(result.applied, 0);
  assert.strictEqual(result.members, 0);
});

test('no context without dataschema is final', async () => {
  const { dataschema, ...noSchema } = edgeJson[1];
  const [e, other] = await eventsToRdf([
    { ...noSchema, id: '42' },
    { ...edgeJson[1], id: '44', type: 'basisregisters.building.update.v1' },
  ]);
  assert.strictEqual(e.via, null);
  const { store, runId, result } = await run([e, other]);
  assert.deepStrictEqual(store.reports(runId).map((r) => [r.kind, r.ceId]), [
    ['no-payload-context', '42'],
    ['no-payload-context', '44'],
  ]);
  assert.strictEqual(result.skipped, 2);
  assert.strictEqual(store.isProcessed(42), true);
  assert.strictEqual(store.isProcessed(44), true);
  const again = await run([e, other], {}, store);
  assert.deepStrictEqual(store.reports(again.runId), []);
  assert.strictEqual(again.result.alreadyProcessed, 2);
});

test('no context for an address schema stays unprocessed', async () => {
  const [e] = await eventsToRdf([
    { ...edgeJson[1], id: '7002', type: 'basisregisters.address.correction.update.v1', dataschema: 'https://example.test/unknown.json' },
  ]);
  assert.strictEqual(e.via, null);
  const { store, runId, result } = await run([e]);
  assert.deepStrictEqual(store.reports(runId).map((r) => [r.kind, r.ceId]), [['no-payload-context', '7002']]);
  assert.strictEqual(store.isProcessed(7002), false);
  assert.strictEqual(result.skipped, 0);
  const again = await run([e], {}, store);
  assert.deepStrictEqual(store.reports(again.runId).map((r) => r.kind), ['no-payload-context']);
});

test('an embedded @context gives invalid-id and the next event is still applied', async () => {
  const bad = structuredClone(historyJson[0]);
  bad.id = '1';
  bad.data.objectId = '9';
  bad.data.attributen[0]['@context'] = { huisnummer: 'https://example.org/evil' };
  const good = { ...historyJson[0], id: '2', data: { ...historyJson[0].data, objectId: '10' } };
  const events = await eventsToRdf([bad, good]);
  assert.ok(events[0].error);
  const { store, runId, result } = await run(events);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['invalid-id']);
  assert.strictEqual(reports[0].ceId, '1');
  assert.match(reports[0].detail, /^conversion failed: .*@context/);
  assert.strictEqual(store.isProcessed(1), false);
  assert.strictEqual(result.applied, 1);
  assert.strictEqual(result.members, 1);
  assert.notStrictEqual(store.getState('10'), null);
});

test('events without data.objectId or versieId are invalid', async () => {
  const bad = await eventsToRdf([
    { id: '5', type: 'basisregisters.address.update.v1', dataschema: ADRES_SCHEMA },
    { ...update(6, SAME), data: { objectId: '1', naamruimte: NAAMRUIMTE } },
    { ...update(7, SAME), data: { naamruimte: NAAMRUIMTE, versieId: SAME } },
  ]);
  const { store, runId } = await run(bad);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['invalid-id', 'invalid-id', 'invalid-id']);
  assert.match(reports[1].detail, /versieIdentificator/);
  assert.match(reports[2].detail, /lokaleIdentificator/);
});

test('unsafe objectId or versieId are invalid and not applied', async () => {
  const bad = await eventsToRdf([update(7, '2024-01-01T00:00:00Z', '1>x'), update(8, 'x y')]);
  const { store, runId, result } = await run(bad);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['invalid-id', 'invalid-id']);
  assert.match(reports[0].detail, /lokaleIdentificator/);
  assert.match(reports[1].detail, /versieIdentificator/);
  assert.strictEqual(result.applied, 0);
  assert.strictEqual([...store.members({ all: true })].length, 0);
});

test('last event first without loadHistory, then the full history', async () => {
  const last = history.at(-1);
  const { store } = await run([last]);
  assert.strictEqual(store.isProcessed(last.sourceId), false);
  const { result } = await run(history, {}, store);
  assert.strictEqual(result.members, 31);
  assert.strictEqual(snapshot(store).length, 31);
  assert.strictEqual(store.getState('200357').versieId, '2026-12-01T09:57:13+01:00');
});

test('a failed backfill is retried in a later call', async () => {
  const last = history.at(-1);
  const { store } = await run([last], {
    bootstrap: true,
    loadHistory: async () => {
      throw new Error('boom');
    },
  });
  assert.strictEqual(store.isProcessed(last.sourceId), false);
  const { runId, result } = await run([last], { bootstrap: true, loadHistory: async () => history }, store);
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
  assert.strictEqual(reports[0].ceId, missing.sourceId);
  assert.strictEqual(result.members, 0);
  assert.strictEqual(result.skipped, 1);
  assert.strictEqual(store.isProcessed(missing.sourceId), false);
  assert.deepStrictEqual(store.getState('200357'), before);
});

const create = (attributen, id = '1') => ({
  ...historyJson[0],
  id,
  data: { ...historyJson[0].data, objectId: '9', attributen },
});

const ADRES = 'https://data.vlaanderen.be/ns/adres#';
const valuesOf = (state, predicate) =>
  state.quads.filter((q) => q.predicate.value === predicate).map((q) => q.object.value);

test('mapped values that cannot be written are reported as invalid-value', async () => {
  const { store, runId, result } = await run(
    await eventsToRdf([
      create([
        { naam: 'huisnummer', oudeWaarde: null, nieuweWaarde: 5 },
        { naam: 'status', oudeWaarde: null, nieuweWaarde: 'voorgesteld' },
        { naam: 'busnummer', oudeWaarde: null, nieuweWaarde: 'A' },
      ]),
    ]),
  );
  assert.strictEqual(result.members, 1);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['invalid-value', 'invalid-value']);
  assert.ok(reports.every((r) => r.ceId === '1' && r.objectId === '9'));
  assert.deepStrictEqual(reports.map((r) => r.detail).sort(), [
    'values not applied: huisnummer',
    'values not applied: status',
  ]);
  const state = store.getState('9');
  assert.deepStrictEqual(valuesOf(state, ADRES + 'huisnummer'), []);
  assert.deepStrictEqual(valuesOf(state, ADRES + 'Adres.status'), []);
  assert.deepStrictEqual(valuesOf(state, ADRES + 'Adresvoorstelling.busnummer'), ['A']);
});

test('a status that is not an IRI is invalid-value and leaves status unchanged', async () => {
  const STATUS = 'https://data.vlaanderen.be/id/concept/adresstatus/inGebruik';
  const bad = structuredClone(update(2, SAME));
  bad.data.attributen = [{ naam: 'status', oudeWaarde: STATUS, nieuweWaarde: 'voorgesteld' }];
  const { store, runId, result } = await run(await eventsToRdf([create(historyJson[0].data.attributen), bad]));
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => [r.kind, r.ceId, r.detail]), [
    ['invalid-value', '2', 'values not applied: status'],
  ]);
  assert.strictEqual(result.applied, 2);
  assert.deepStrictEqual(valuesOf(store.getState('9'), ADRES + 'Adres.status'), [STATUS]);
});

test('an IRI with whitespace is invalid-value and does not clear the stored value', async () => {
  const POST = 'https://data.vlaanderen.be/id/postinfo/9000';
  const bad = structuredClone(update(2, SAME));
  bad.data.attributen = [{ naam: 'heeftPostinfo', oudeWaarde: POST, nieuweWaarde: 'https://x/a b' }];
  const { store, runId } = await run(await eventsToRdf([create([{ naam: 'heeftPostinfo', oudeWaarde: null, nieuweWaarde: POST }]), bad]));
  assert.deepStrictEqual(store.reports(runId).map((r) => [r.kind, r.ceId, r.detail]), [
    ['invalid-value', '2', 'values not applied: heeftPostinfo'],
  ]);
  assert.deepStrictEqual(valuesOf(store.getState('9'), ADRES + 'heeftPostinfo'), [POST]);
});

test('a failed context lookup is reported and leaves the event unprocessed', async () => {
  const [e] = await eventsToRdf([{ ...edgeJson[1], id: '43' }]);
  const failed = { ...e, warnings: ['schema https://x/s.json: HTTP 503'] };
  const { store, runId, result } = await run([failed]);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['no-payload-context']);
  assert.match(reports[0].detail, /HTTP 503/);
  assert.strictEqual(store.isProcessed(43), false);
  assert.strictEqual(result.skipped, 0);
});

test('attributes without a mapping are reported as unmapped-attribute', async () => {
  const { store, runId } = await run(
    await eventsToRdf([
      create([
        { naam: 'huisnummer', oudeWaarde: null, nieuweWaarde: '1' },
        { naam: 'foo', oudeWaarde: null, nieuweWaarde: 'bar' },
      ]),
    ]),
  );
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['unmapped-attribute']);
  assert.strictEqual(reports[0].detail, 'unmapped attributes: foo');
});

test('an attribute of an unknown cf: class is reported with its class IRI', async () => {
  const CLS = 'https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#nieuwVeld';
  const { store, runId } = await run(
    await eventsToRdf([
      create([
        { naam: 'huisnummer', oudeWaarde: null, nieuweWaarde: '1' },
        { naam: CLS, oudeWaarde: null, nieuweWaarde: 'x' },
      ]),
    ]),
  );
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => [r.kind, r.detail]), [['unmapped-attribute', `unmapped attributes: ${CLS}`]]);
});

test('events without a valid time are invalid, not thrown', async () => {
  const variant = (id, change) => {
    const e = structuredClone(historyJson[0]);
    e.id = String(id);
    e.data.objectId = String(id);
    change(e);
    return e;
  };
  const noTime = variant(10, (e) => delete e.time);
  const badTime = variant(11, (e) => (e.time = 'yesterday'));
  const fractional = variant(14, (e) => (e.time = '2023-11-01T16:49:45.1702437+01:00'));
  const { store, runId, result } = await run(await eventsToRdf([noTime, badTime, fractional]));
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['invalid-id', 'invalid-id']);
  assert.match(reports[0].detail, /time/);
  assert.match(reports[1].detail, /time/);
  assert.strictEqual(result.members, 1);
});

test('historyStartReport ignores invalid ids and fully processed histories', async () => {
  const store = openStore();
  const tail = history.slice(1);
  const [junk] = await eventsToRdf([{ ...historyJson[0], id: 'x' }]);
  const withJunk = [junk, ...tail];
  const report = historyStartReport(withJunk, '200357', store.isProcessed);
  assert.strictEqual(report.kind, 'history-not-starting-with-create');
  assert.strictEqual(report.ceId, tail[0].sourceId);
  assert.match(report.detail, /^history starts with basisregisters\.address\.\w+\.v1, not a create$/);
  assert.strictEqual(historyStartReport(history, '200357', store.isProcessed), null);
  const runId = store.startRun();
  for (const e of tail) store.markProcessed(e.sourceId, runId);
  assert.strictEqual(historyStartReport(withJunk, '200357', store.isProcessed), null);
  store.close();
});

// --repair. Event #n is the n-th event of the 200357 history in ascending ce:id order.
const ascending = [...history].sort((a, b) => Number(a.sourceId) - Number(b.sourceId));
const without = (...positions) => ascending.filter((_, i) => !positions.includes(i + 1));
const counting = (events) => {
  const loader = async () => {
    loader.calls++;
    return events;
  };
  loader.calls = 0;
  return loader;
};
const kindsAt = (store, runId, ceId) =>
  store.reports(runId).filter((r) => r.ceId === ceId).map((r) => r.kind);

test('--repair writes the missed event and rebuilds the state', async () => {
  const full = await run(history);
  const loadHistory = counting(history);
  const { store, runId } = await run(without(10), { repair: true, loadHistory });
  assert.strictEqual(loadHistory.calls, 1);
  const eleventh = ascending[10].sourceId;
  const repaired = store.reports(runId).filter((r) => r.kind === 'state-repaired');
  assert.deepStrictEqual(repaired, [
    {
      kind: 'state-repaired',
      ceId: eleventh,
      objectId: '200357',
      detail: 'state rebuilt from history; 1 missed events written',
    },
  ]);
  assert.deepStrictEqual(
    [...new Set(store.reports(runId).map((r) => r.kind))].sort(),
    ['oudeWaarde-mismatch', 'state-repaired'],
  );
  assert.ok(store.isProcessed(ascending[9].sourceId));
  assert.deepStrictEqual(store.getState('200357'), full.store.getState('200357'));
  assert.deepStrictEqual(snapshot(store), snapshot(full.store));
});

test('--repair loads the history once for two mismatches of one address', async () => {
  const full = await run(history);
  const loadHistory = counting(history);
  const { store, runId } = await run(without(10, 20), { repair: true, loadHistory });
  assert.strictEqual(loadHistory.calls, 1);
  const repaired = store.reports(runId).filter((r) => r.kind === 'state-repaired');
  assert.deepStrictEqual(repaired.map((r) => r.ceId), [ascending[10].sourceId, ascending[20].sourceId]);
  assert.ok(repaired.every((r) => r.detail === 'state rebuilt from history; 1 missed events written'));
  assert.deepStrictEqual(snapshot(store), snapshot(full.store));
});

test('--repair with a history that disagrees reports the mismatch again and terminates', async () => {
  const plain = await run(without(10));
  const eleventh = ascending[10].sourceId;
  const once = kindsAt(plain.store, plain.runId, eleventh);
  assert.ok(once.length > 0 && once.every((k) => k === 'oudeWaarde-mismatch'));

  const loadHistory = counting(without(10));
  const { store, runId } = await run(without(10), { repair: true, loadHistory });
  assert.strictEqual(loadHistory.calls, 1);
  const kinds = kindsAt(store, runId, eleventh);
  assert.strictEqual(kinds.filter((k) => k === 'oudeWaarde-mismatch').length, 2 * once.length);
  assert.deepStrictEqual(kinds.filter((k) => k === 'state-repaired'), ['state-repaired']);
  assert.strictEqual(
    store.reports(runId).find((r) => r.kind === 'state-repaired').detail,
    'state rebuilt from history; 0 missed events written',
  );
  assert.deepStrictEqual(snapshot(store), snapshot(plain.store));
});

test('without --repair a mismatch is reported and applied, and no history is loaded', async () => {
  const plain = await run(without(10));
  const loadHistory = counting(history);
  const { store, runId } = await run(without(10), { loadHistory });
  assert.strictEqual(loadHistory.calls, 0);
  assert.deepStrictEqual(store.reports(runId), plain.store.reports(plain.runId).map((r) => ({ ...r })));
  assert.ok(store.reports(runId).every((r) => r.kind === 'oudeWaarde-mismatch'));
  assert.ok(!store.isProcessed(ascending[9].sourceId));
  assert.ok(store.isProcessed(ascending[10].sourceId));
  assert.deepStrictEqual(snapshot(store), snapshot(plain.store));
});

test('--repair with a failing loader reports backfill-failed and applies as today', async () => {
  const plain = await run(without(10));
  const { store, runId } = await run(without(10), {
    repair: true,
    loadHistory: async () => {
      throw new Error('boom');
    },
  });
  const kinds = store.reports(runId).map((r) => r.kind);
  assert.deepStrictEqual(kinds.filter((k) => k === 'backfill-failed'), ['backfill-failed']);
  assert.ok(!kinds.includes('state-repaired'));
  assert.deepStrictEqual(snapshot(store), snapshot(plain.store));
});

test('--repair with a history that gives no state leaves the stored state alone', async () => {
  const plain = await run(without(10));
  const updatesOnly = ascending.slice(1);
  const { store, runId } = await run(without(10), { repair: true, loadHistory: async () => updatesOnly });
  const failed = store.reports(runId).filter((r) => r.kind === 'backfill-failed');
  assert.deepStrictEqual(failed.map((r) => r.detail), [
    `history gives no state before event ${ascending[10].sourceId}`,
  ]);
  assert.ok(!store.reports(runId).some((r) => r.kind === 'state-repaired'));
  assert.deepStrictEqual(snapshot(store), snapshot(plain.store));
});

test('--repair alone does not backfill an unknown address', async () => {
  const loadHistory = counting(history);
  const { store, runId, result } = await run([history.at(-1)], { repair: true, loadHistory });
  assert.strictEqual(loadHistory.calls, 0);
  assert.deepStrictEqual(store.reports(runId).map((r) => r.kind), ['unknown-object']);
  assert.strictEqual(result.members, 0);
});

test('--bootstrap and --repair on one address load the history once', async () => {
  const full = await run(history);
  const loadHistory = counting(history);
  const input = [ascending[10], ascending[12]];
  const { store, runId } = await run(input, { bootstrap: true, repair: true, loadHistory });
  assert.strictEqual(loadHistory.calls, 1);
  const repaired = store.reports(runId).filter((r) => r.kind === 'state-repaired');
  assert.deepStrictEqual(repaired.map((r) => [r.ceId, r.detail]), [
    [ascending[12].sourceId, 'state rebuilt from history; 1 missed events written'],
  ]);
  assert.deepStrictEqual(snapshot(store), snapshot(full.store).slice(0, 13));
});

// Invented correction events; every schema resolves to the shipped address payload context.
const adresContext = loadJson(new URL('../contexts/wijzigingen-payload.jsonld', import.meta.url));
const withAdres = async () => ({ context: adresContext, via: 'config', source: 'wijzigingen-payload.jsonld', warnings: [] });
const CORRECTION_TIME = '2026-08-02T09:00:00.1+02:00';
const FAULTY = '2026-07-29T16:28:05+02:00';
const created = {
  specversion: '1.0',
  id: '6000',
  time: FAULTY,
  type: 'basisregisters.address.create.v1',
  dataschema: 'https://example.test/schemas/adres.json',
  subject: 'https://data.vlaanderen.be/id/adres/4711',
  data: {
    objectId: '4711',
    naamruimte: NAAMRUIMTE,
    versieId: FAULTY,
    attributen: [{ naam: 'huisnummer', oudeWaarde: null, nieuweWaarde: '2' }],
  },
};
const correction = (id, data = {}, over = {}) => ({
  specversion: '1.0',
  id: String(id),
  time: CORRECTION_TIME,
  type: 'basisregisters.address.correction.update.v1',
  dataschema: 'https://example.test/schemas/adres-correctie.json',
  subject: 'https://data.vlaanderen.be/id/adres/4711',
  data: {
    objectId: '4711',
    naamruimte: NAAMRUIMTE,
    versieId: '2026-08-02T09:00:00+02:00',
    invloedOpHuidigeToestand: true,
    correctieCategorie: 'inhoudCorrectie',
    corrigeert: { id: '6000', time: FAULTY },
    attributen: [{ naam: 'huisnummer', oudeWaarde: '1', foutieveWaarde: '2', nieuweWaarde: '3' }],
    ...data,
  },
  ...over,
});
const withAdresRdf = (events) => eventsToRdf(events, { resolve: withAdres });

test('annulled event is reported and marked processed', async () => {
  const [e] = await eventsToRdf([
    { specversion: '1.0', id: '7001', type: 'basisregisters.address.update.v1', subject: 'https://data.vlaanderen.be/id/adres/4711', data: null },
  ]);
  assert.strictEqual(e.annulled, true);
  const { store, runId, result } = await run([e]);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => [r.kind, r.ceId]), [['event-annulled', '7001']]);
  assert.strictEqual(reports[0].detail, 'data is null; event annulled');
  assert.strictEqual(store.isProcessed(7001), true);
  assert.strictEqual(result.skipped, 1);
  assert.strictEqual(result.members, 0);
  const again = await run([e], {}, store);
  assert.deepStrictEqual(store.reports(again.runId), []);
  assert.strictEqual(again.result.alreadyProcessed, 1);
});

test('correction.transform without objectId', async () => {
  const [e] = await withAdresRdf([
    {
      specversion: '1.0',
      id: '7003',
      time: CORRECTION_TIME,
      type: 'basisregisters.address.correction.transform.v1',
      dataschema: 'https://example.test/schemas/adres-transformatie.json',
      subject: 'https://data.vlaanderen.be/id/adres/4711',
      data: { transformatie: { vanId: 'https://data.vlaanderen.be/id/adres/4711', naarId: 'https://data.vlaanderen.be/id/adres/4712' } },
    },
  ]);
  const { store, runId, result } = await run([e]);
  assert.deepStrictEqual(store.reports(runId).map((r) => [r.kind, r.ceId]), [['transform-skipped', '7003']]);
  assert.strictEqual(store.isProcessed(7003), true);
  assert.strictEqual(result.skipped, 1);
});

test('a plain address transform (no objectId, no subject) is skipped and marked processed', async () => {
  const [e] = await withAdresRdf([
    {
      specversion: '1.0',
      id: '7004',
      time: CORRECTION_TIME,
      type: 'basisregisters.address.transform.v1',
      dataschema: 'https://example.test/schemas/adres-transform.json',
      data: {
        transformaties: [{ vanId: 'https://data.vlaanderen.be/id/adres/4711', naarId: 'https://data.vlaanderen.be/id/adres/4712' }],
        nisCodes: ['44021'],
      },
    },
  ]);
  const { store, runId, result } = await run([e]);
  assert.deepStrictEqual(store.reports(runId).map((r) => [r.kind, r.ceId]), [['transform-skipped', '7004']]);
  assert.strictEqual(store.isProcessed(7004), true);
  assert.strictEqual(result.skipped, 1);
});

test('correction without versieId uses ce:time', async () => {
  const { versieId, ...noVersieId } = correction(7004).data;
  const events = await withAdresRdf([created, correction(7004, {}, { data: noVersieId })]);
  const { store, runId, result } = await run(events);
  assert.deepStrictEqual(store.reports(runId), []);
  assert.strictEqual(result.members, 2);
  const m = [...store.members({ all: true })].find((x) => x.ceId === '7004');
  assert.ok(m.puri.endsWith(`/4711/${CORRECTION_TIME}`), m.puri);
  assert.strictEqual(m.revisionOf, `${NAAMRUIMTE}/4711/${FAULTY}`);
});

test('unknown correctieCategorie is invalid-id', async () => {
  const { store, runId, result } = await run(await withAdresRdf([created, correction(7005, { correctieCategorie: 'iets' })]));
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => [r.kind, r.ceId, r.objectId]), [['invalid-id', '7005', '4711']]);
  assert.strictEqual(reports[0].detail, 'cf:correctieCategorie "iets" is not gemistEvent or inhoudCorrectie');
  assert.strictEqual(result.members, 1);
  assert.strictEqual(store.isProcessed(7005), false);
});

test('a correction without cf:corrigeertVersieId is invalid-id and writes no member', async () => {
  const { corrigeert, ...noCorrigeert } = correction(7006).data;
  const { store, runId, result } = await run(await withAdresRdf([correction(7006, {}, { data: noCorrigeert })]));
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['invalid-id']);
  assert.strictEqual(reports[0].detail, 'missing cf:corrigeertVersieId');
  assert.strictEqual(result.members, 0);
  assert.strictEqual([...store.members({ all: true })].length, 0);
});

test('an unsafe cf:corrigeertVersieId is invalid-id and writes no member', async () => {
  const events = await withAdresRdf([created, correction(7007, { corrigeert: { id: '6000', time: 'x> <y' } })]);
  const { store, runId, result } = await run(events);
  const reports = store.reports(runId);
  assert.deepStrictEqual(reports.map((r) => r.kind), ['invalid-id']);
  assert.strictEqual(reports[0].detail, 'cf:corrigeertVersieId "x> <y" is not an ISO-8601 date-time with offset');
  assert.strictEqual(result.members, 1);
  assert.ok([...store.members({ all: true })].every((m) => m.ceId !== '7007'));
});

test('an unknown correction kind is unsupported-object', async () => {
  const events = await withAdresRdf([created, correction(7008, {}, { type: 'basisregisters.address.correction.foo.v1' })]);
  const { store, runId, result } = await run(events);
  assert.deepStrictEqual(store.reports(runId).map((r) => [r.kind, r.ceId]), [['unsupported-object', '7008']]);
  assert.strictEqual(result.members, 1);
});
