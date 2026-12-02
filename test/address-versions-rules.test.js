import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyEvent, eventKind, versionPuri, basePuri, REPORT } from '../src/address-versions/rules.js';

const history = JSON.parse(
  readFileSync(new URL('../fixtures/staging-adres-200357-history.json', import.meta.url), 'utf8'),
);

let seq = 0;
function ev(id, kind, objectId, versieId, attrs = [], extra = {}) {
  return {
    id: String(id),
    type: `basisregisters.address.${kind}.v1`,
    time: `2024-01-01T00:00:0${seq++ % 10}+01:00`,
    basisregisterseventtype: `Test_${kind}`,
    subject: `https://data.vlaanderen.be/id/adres/${objectId}`,
    data: {
      objectId,
      naamruimte: 'https://data.vlaanderen.be/id/adres',
      versieId,
      attributen: attrs.map(([naam, oudeWaarde, nieuweWaarde]) => ({ naam, oudeWaarde, nieuweWaarde })),
    },
    ...extra,
  };
}

test('eventKind and puri helpers', () => {
  assert.equal(eventKind({ type: 'basisregisters.address.update.v1' }), 'update');
  assert.equal(eventKind({ type: 'basisregisters.streetname.update.v1' }), null);
  assert.equal(eventKind({}), null);
  assert.equal(basePuri('1'), 'https://data.vlaanderen.be/id/adres/1');
  assert.equal(versionPuri('1', 'v'), 'https://data.vlaanderen.be/id/adres/1/v');
  assert.equal(Object.isFrozen(REPORT), true);
});

test('create from the real 200357 history', () => {
  const { state, member, reports } = applyEvent(null, history[0]);
  assert.equal(state.attrs.huisnummer, '9');
  assert.equal(state.attrs.status, 'https://data.vlaanderen.be/id/concept/adresstatus/inGebruik');
  assert.equal(state.attrs['positie.geometrie'].length, 2);
  assert.equal(member.puri, 'https://data.vlaanderen.be/id/adres/200357/2023-11-01T16:49:45+01:00');
  assert.deepEqual(reports, []);
});

test('replaying the whole 200357 history gives no reports', () => {
  let state = null;
  assert.equal(history.length, 31);
  for (const e of history) {
    const r = applyEvent(state, e);
    assert.equal(r.reports.length, 0, `event ${e.id}: ${JSON.stringify(r.reports)}`);
    state = r.state;
  }
  assert.equal(state.versieId, '2026-12-01T09:57:13+01:00');
});

test('null removes, [] sets empty', () => {
  const s0 = applyEvent(null, ev(1, 'create', '5', 'v1', [['busnummer', null, 'A'], ['x', null, [1]]])).state;
  const { state } = applyEvent(s0, ev(2, 'update', '5', 'v2', [['busnummer', 'A', null], ['x', [1], []]]));
  assert.equal('busnummer' in state.attrs, false);
  assert.deepEqual(state.attrs.x, []);
});

test('oudeWaarde mismatch is reported and applied', () => {
  const s0 = applyEvent(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9']])).state;
  const { state, reports } = applyEvent(s0, ev(2, 'update', '5', 'v2', [['huisnummer', '7', '11']]));
  assert.equal(reports.length, 1);
  assert.equal(reports[0].kind, 'oudeWaarde-mismatch');
  assert.equal(reports[0].ceId, '2');
  assert.equal(reports[0].objectId, '5');
  assert.equal(state.attrs.huisnummer, '11');
});

test('version update without attributes emits a member', () => {
  const s0 = applyEvent(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9']])).state;
  const { state, member, reports } = applyEvent(s0, ev(2, 'update', '5', 'v2'));
  assert.deepEqual(member.attrs, s0.attrs);
  assert.equal(member.versieId, 'v2');
  assert.equal(state.versieId, 'v2');
  assert.deepEqual(reports, []);
});

test('delete emits a tombstone; later update is skipped; create re-opens with replaced state', () => {
  const s0 = applyEvent(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9'], ['busnummer', null, 'A']])).state;
  const d = applyEvent(s0, ev(2, 'delete', '5', 'v2'));
  assert.equal(d.member.tombstone, true);
  assert.deepEqual(d.member.attrs, {});
  assert.equal(d.state.deleted, true);
  const dd = applyEvent(d.state, ev(3, 'delete', '5', 'v3'));
  assert.equal(dd.skipped, true);
  assert.equal(dd.reports[0].kind, 'delete-after-delete');
  const u = applyEvent(d.state, ev(4, 'update', '5', 'v4', [['huisnummer', '9', '10']]));
  assert.equal(u.skipped, true);
  assert.equal(u.member, null);
  assert.deepEqual(u.reports.map((r) => r.kind), ['update-after-delete']);
  assert.equal(u.state, d.state);
  const c = applyEvent(d.state, ev(5, 'create', '5', 'v5', [['huisnummer', null, '3']]));
  assert.equal(c.skipped, false);
  assert.deepEqual(c.reports, []);
  assert.equal(c.state.deleted, false);
  assert.deepEqual(c.state.attrs, { huisnummer: '3' });
  assert.equal(c.member.tombstone, false);
});

test('create on live address replaces and warns', () => {
  const s0 = applyEvent(null, ev(1, 'create', '5', 'v1', [['huisnummer', null, '9'], ['busnummer', null, 'A']])).state;
  const { state, reports } = applyEvent(s0, ev(2, 'create', '5', 'v2', [['huisnummer', null, '3']]));
  assert.deepEqual(reports.map((r) => r.kind), ['create-on-existing']);
  assert.deepEqual(state.attrs, { huisnummer: '3' });
});

test('unknown object, transform, other register', () => {
  const u = applyEvent(null, ev(1, 'update', '5', 'v1', [['a', null, 'b']]));
  assert.equal(u.skipped, true);
  assert.equal(u.state, null);
  assert.equal(u.reports[0].kind, 'unknown-object');
  const d = applyEvent(null, ev(2, 'delete', '5', 'v1'));
  assert.equal(d.reports[0].kind, 'unknown-object');
  const s0 = applyEvent(null, ev(3, 'create', '5', 'v1', [['a', null, 'b']])).state;
  const t = applyEvent(s0, ev(4, 'transform', '5', 'v2'));
  assert.equal(t.skipped, true);
  assert.equal(t.reports[0].kind, 'transform-skipped');
  assert.equal(t.state, s0);
  const o = applyEvent(s0, { ...ev(5, 'update', '5', 'v3'), type: 'basisregisters.streetname.update.v1' });
  assert.equal(o.skipped, true);
  assert.equal(o.member, null);
  assert.equal(o.reports[0].kind, 'unsupported-object');
});

test('does not mutate inputs', () => {
  const prev = applyEvent(null, ev(1, 'create', '5', 'v1', [['x', null, [1]], ['h', null, '9']])).state;
  const event = ev(2, 'update', '5', 'v2', [['x', [1], [2]], ['h', '8', null]]);
  const pc = structuredClone(prev);
  const ec = structuredClone(event);
  const r = applyEvent(prev, event);
  r.state.attrs.x.push(3);
  r.member.attrs.x.push(4);
  assert.deepEqual(prev, pc);
  assert.deepEqual(event, ec);
});
