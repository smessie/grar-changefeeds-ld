import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/address-versions/store.js';

const rec = (ceId, puri = `https://data.vlaanderen.be/id/adres/1/${ceId}`) => ({
  puri,
  objectId: '1',
  versieId: String(ceId),
  ceId: String(ceId),
  time: '2024-01-01T00:00:00Z',
  eventType: 'AddressWasRegistered',
  tombstone: false,
  attrs: { straat: 'A', n: [1, 2] },
});

test('state round-trips', () => {
  const store = openStore();
  const s = { attrs: { a: 1, b: ['x'] }, deleted: false, versieId: 'v1' };
  store.putState('1', s);
  assert.deepStrictEqual(store.getState('1'), s);
  assert.strictEqual(store.getState('2'), null);
  store.close();
});

test('processed ids', () => {
  const store = openStore();
  const run = store.startRun();
  store.markProcessed('5', run);
  assert.strictEqual(store.isProcessed('5'), true);
  assert.strictEqual(store.isProcessed('6'), false);
  store.close();
});

test('putMember replaces by puri and returns the old record', () => {
  const store = openStore();
  const run = store.startRun();
  const a = rec(1, 'p');
  const b = { ...rec(2, 'p'), tombstone: true };
  assert.strictEqual(store.putMember(a, run), null);
  assert.deepStrictEqual(store.putMember(b, run), a);
  assert.deepStrictEqual([...store.members({ all: true })], [b]);
  store.close();
});

test('members of a run only, in ce:id order', () => {
  const store = openStore();
  const r1 = store.startRun();
  const r2 = store.startRun();
  assert.ok(r2 > r1);
  for (const id of ['10', '9', '100']) store.putMember(rec(id), r1);
  store.putMember(rec('7'), r2);
  assert.deepStrictEqual([...store.members({ runId: r1 })].map((m) => m.ceId), ['9', '10', '100']);
  assert.strictEqual([...store.members({ all: true })].length, 4);
  store.close();
});

test('reports round-trip per run', () => {
  const store = openStore();
  const r1 = store.startRun();
  const r2 = store.startRun();
  const rep = { kind: 'k', ceId: '3', objectId: '1', detail: 'd' };
  store.addReport(r1, rep);
  assert.deepStrictEqual(store.reports(r1), [rep]);
  assert.deepStrictEqual(store.reports(r2), []);
  store.close();
});

test('transaction rolls back', () => {
  const store = openStore();
  assert.throws(() =>
    store.transaction(() => {
      store.putState('1', { attrs: {}, deleted: false, versieId: 'v' });
      throw new Error('boom');
    }), /boom/);
  assert.strictEqual(store.getState('1'), null);
  assert.strictEqual(store.transaction(() => 42), 42);
  store.close();
});

test('persists across reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'av-store-'));
  try {
    const path = join(dir, 's.sqlite');
    const s = { attrs: { a: 1 }, deleted: true, versieId: 'v' };
    const one = openStore(path);
    one.putState('1', s);
    one.close();
    const two = openStore(path);
    assert.deepStrictEqual(two.getState('1'), s);
    two.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the last applied ce:id is kept with the state', () => {
  const store = openStore();
  const s = { attrs: {}, deleted: false, versieId: 'v' };
  assert.strictEqual(store.lastCeId('1'), null);
  store.putState('1', s, '42');
  assert.strictEqual(store.lastCeId('1'), 42);
  assert.deepStrictEqual(store.getState('1'), s);
  store.close();
});

test('a state file without state.ce_id is upgraded on open', () => {
  const dir = mkdtempSync(join(tmpdir(), 'av-store-'));
  try {
    const path = join(dir, 'old.sqlite');
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE state (object_id TEXT PRIMARY KEY, attrs TEXT NOT NULL,
      deleted INTEGER NOT NULL, versie_id TEXT NOT NULL);
      INSERT INTO state VALUES ('1', '{}', 0, 'v');`);
    old.close();
    const store = openStore(path);
    assert.strictEqual(store.lastCeId('1'), null);
    store.putState('1', { attrs: {}, deleted: false, versieId: 'w' }, '7');
    assert.strictEqual(store.lastCeId('1'), 7);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
