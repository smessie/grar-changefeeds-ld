import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyEvent } from '../src/address-versions/rules.js';
import { compareWithDetail, verifyEntry } from '../src/address-versions/verify.js';

const read = (n) => JSON.parse(readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8'));
const history = read('staging-adres-200357-history.json');
const detail = read('staging-adres-200357-detail.json');
const state = history.reduce((prev, e) => applyEvent(prev, e).state, null);

const withPos = (pos) => {
  const d = structuredClone(detail);
  d.adresPositie.geometrie.gml = d.adresPositie.geometrie.gml.replace(/<gml:pos>[^<]*</, `<gml:pos>${pos}<`);
  return d;
};

test('200357 matches GRAR', () => {
  assert.deepEqual(compareWithDetail(state, detail), []);
});

test('a changed huisnummer is reported', () => {
  const d = { ...structuredClone(detail), huisnummer: '11' };
  assert.deepEqual(compareWithDetail(state, d), [{ field: 'huisnummer', ours: '9', grar: '11' }]);
});

test('coordinates compare numerically', () => {
  assert.deepEqual(compareWithDetail(state, withPos('146959.820 163136.090')), []);
  assert.deepEqual(compareWithDetail(state, withPos('146959.823 163136.088')), []);
  const diffs = compareWithDetail(state, withPos('146960.82 163136.09'));
  assert.equal(diffs.length, 1);
  assert.equal(diffs[0].field, 'positie.geometrie');
  assert.deepEqual(diffs[0].ours, [146959.82, 163136.09]);
  assert.deepEqual(diffs[0].grar, [146960.82, 163136.09]);
});

test('unparseable position is reported, not thrown', () => {
  const d = structuredClone(detail);
  d.adresPositie.geometrie.gml = '<broken/>';
  const diffs = compareWithDetail(state, d);
  assert.equal(diffs.length, 1);
  assert.equal(diffs[0].grar, null);
});

test('busnummer present on one side only', () => {
  const s = { ...state, attrs: { ...state.attrs, busnummer: 'A' } };
  assert.deepEqual(compareWithDetail(s, detail), [{ field: 'busnummer', ours: 'A', grar: undefined }]);
});

test('a deleted state is compared like any other', () => {
  const diffs = compareWithDetail({ attrs: {}, deleted: true, versieId: 'x' }, detail);
  assert.ok(diffs.some((d) => d.field === 'huisnummer' && d.ours === undefined));
});

test('verifyEntry: differences for a live state, an explicit marker for a deleted one', () => {
  assert.deepEqual(verifyEntry(state, detail), []);
  const entry = verifyEntry({ attrs: {}, deleted: true, versieId: 'x' }, detail);
  assert.equal(entry.deleted, true);
  assert.ok(entry.differences.some((d) => d.field === 'huisnummer'));
});
