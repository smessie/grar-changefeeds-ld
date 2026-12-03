import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DataFactory } from 'n3';
import { applyEvent, basePuri } from '../src/address-versions/rules.js';
import { readEvent } from '../src/address-versions/event-fields.js';
import { compareWithDetail, verifyEntry, stateValues } from '../src/address-versions/verify.js';
import { eventsToRdf } from '../src/event-rdf.js';

const { namedNode, literal, quad } = DataFactory;
const read = (n) => JSON.parse(readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8'));
const history = await eventsToRdf(read('staging-adres-200357-history.json'));
const detail = read('staging-adres-200357-detail.json');
const state = history.reduce((prev, e) => applyEvent(prev, readEvent(e).fields).state, null);

const withPos = (pos) => {
  const d = structuredClone(detail);
  d.adresPositie.geometrie.gml = d.adresPositie.geometrie.gml.replace(/<gml:pos>[^<]*</, `<gml:pos>${pos}<`);
  return d;
};

test('stateValues reads the MAPPING names from the RDF state', () => {
  const v = stateValues(state);
  assert.equal(v.huisnummer, '9');
  assert.equal(v.officieelToegekend, true);
  assert.match(v.status, /^https:\/\/data\.vlaanderen\.be\/id\/concept\/adresstatus\//);
  assert.match(v.heeftStraatnaam, /^https:\/\/data\.vlaanderen\.be\/id\/straatnaam\//);
  assert.match(v['positie.methode'], /^https:\/\/data\.vlaanderen\.be\/id\/concept\/geometriemethode\//);
  assert.equal(v.busnummer, undefined);
  assert.equal(v['positie.geometrie'].length, 2);
  assert.ok(v['positie.geometrie'].every((g) => g['@type'] === 'Punt' && g.gml.startsWith('<gml:Point')));
  assert.deepEqual(stateValues(null), {});
});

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
  const bus = quad(
    namedNode(basePuri('200357')),
    namedNode('https://data.vlaanderen.be/ns/adres#Adresvoorstelling.busnummer'),
    literal('A'),
  );
  const s = { ...state, quads: [...state.quads, bus] };
  assert.deepEqual(compareWithDetail(s, detail), [{ field: 'busnummer', ours: 'A', grar: undefined }]);
});

test('a deleted state is compared like any other', () => {
  const diffs = compareWithDetail({ quads: [], deleted: true, versieId: 'x' }, detail);
  assert.ok(diffs.some((d) => d.field === 'huisnummer' && d.ours === undefined));
});

test('verifyEntry: differences for a live state, an explicit marker for a deleted one', () => {
  assert.deepEqual(verifyEntry(state, detail), []);
  const entry = verifyEntry({ quads: [], deleted: true, versieId: 'x' }, detail);
  assert.equal(entry.deleted, true);
  assert.ok(entry.differences.some((d) => d.field === 'huisnummer'));
});
