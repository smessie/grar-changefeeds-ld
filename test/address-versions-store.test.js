import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DataFactory } from 'n3';
import { openStore } from '../src/address-versions/store.js';

const { namedNode: nn, blankNode: bn, literal: lit, quad: q } = DataFactory;
const P = 'https://data.vlaanderen.be/ns/';
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const base = 'https://data.vlaanderen.be/id/adres/1';
// Sorted like rules.js sorts a state: an address, a position node and a geometry node.
const QUADS = [
  q(nn(base), nn(P + 'adres#huisnummer'), lit('5', nn(XSD_STRING))),
  q(nn(base), nn(P + 'adres#positie'), bn('pos')),
  q(bn('pos'), nn('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'), nn(P + 'generiek#GeografischePositie')),
  q(bn('pos'), nn('https://www.w3.org/ns/locn#geometry'), bn('g0')),
  q(bn('g0'), nn('http://www.opengis.net/ont/geosparql#asGML'),
    lit('<gml:Point a="b\\c">\n"x" \u00e9</gml:Point>', nn('http://www.opengis.net/ont/geosparql#gmlLiteral'))),
];

const rec = (ceId, puri = `https://data.vlaanderen.be/id/adres/1/${ceId}`) => ({
  puri,
  objectId: '1',
  versieId: String(ceId),
  ceId: String(ceId),
  time: '2024-01-01T00:00:00Z',
  eventType: 'AddressWasRegistered',
  tombstone: false,
  revisionOf: null,
  quads: QUADS,
});

test('state round-trips', () => {
  const store = openStore();
  const s = { quads: QUADS, deleted: false, versieId: 'v1' };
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
      store.putState('1', { quads: [], deleted: false, versieId: 'v' });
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
    const s = { quads: QUADS, deleted: true, versieId: 'v' };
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
  const s = { quads: [], deleted: false, versieId: 'v' };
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
    old.exec(`CREATE TABLE state (object_id TEXT PRIMARY KEY, quads TEXT NOT NULL,
      deleted INTEGER NOT NULL, versie_id TEXT NOT NULL);
      INSERT INTO state VALUES ('1', '', 0, 'v');`);
    old.close();
    const store = openStore(path);
    assert.strictEqual(store.lastCeId('1'), null);
    store.putState('1', { quads: [], deleted: false, versieId: 'w' }, '7');
    assert.strictEqual(store.lastCeId('1'), 7);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a state file from the JSON version of feed B is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'av-store-'));
  try {
    const path = join(dir, 'json.sqlite');
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE state (object_id TEXT PRIMARY KEY, attrs TEXT NOT NULL,
      deleted INTEGER NOT NULL, versie_id TEXT NOT NULL);`);
    old.close();
    assert.throws(() => openStore(path), /JSON version of feed B/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a state with a geometry round-trips as equal sorted N-Triples', () => {
  const store = openStore();
  store.putState('1', { quads: QUADS, deleted: false, versieId: 'v' });
  const got = store.getState('1').quads;
  const lines = (qs) => qs.map((x) => `${x.subject.termType}:${x.subject.value} ${x.predicate.value} ${x.object.termType}:${x.object.value}`).sort();
  assert.deepStrictEqual(lines(got), lines(QUADS));
  assert.ok(got.every((x) => x.subject.termType !== 'BlankNode' || ['pos', 'g0'].includes(x.subject.value)));
  assert.strictEqual(got[4].object.value, QUADS[4].object.value);
  store.close();
});

test('revisionOf round-trips and old member tables get the column', () => {
  const store = openStore();
  const rev = 'https://data.vlaanderen.be/id/adres/1/old';
  const run = store.startRun();
  store.putMember({ ...rec('2'), revisionOf: rev }, run);
  store.putMember(rec('3'), run);
  const got = [...store.members({ all: true })];
  assert.strictEqual(got[0].revisionOf, rev);
  assert.strictEqual(got[1].revisionOf, null);
  store.close();

  const dir = mkdtempSync(join(tmpdir(), 'av-store-'));
  try {
    const path = join(dir, 'old.sqlite');
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE member (puri TEXT PRIMARY KEY, object_id TEXT NOT NULL, versie_id TEXT NOT NULL,
      ce_id INTEGER NOT NULL, time TEXT, event_type TEXT, tombstone INTEGER NOT NULL, quads TEXT NOT NULL,
      run_id INTEGER NOT NULL);
      INSERT INTO member VALUES ('https://data.vlaanderen.be/id/adres/1/1', '1', '1', 1, NULL, NULL, 0, '', 1);`);
    old.close();
    const upgraded = openStore(path);
    assert.strictEqual([...upgraded.members({ all: true })][0].revisionOf, null);
    upgraded.putMember({ ...rec('2'), revisionOf: rev }, 1);
    assert.strictEqual([...upgraded.members({ all: true })][1].revisionOf, rev);
    upgraded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
