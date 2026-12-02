import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyEvent } from '../src/address-versions/rules.js';
import {
  PREFIXES, STREAM_IRI, TOMBSTONE_CLASS, droppedValues, memberQuads, streamQuads, unmappedAttributes,
} from '../src/address-versions/member.js';

const history = JSON.parse(
  readFileSync(new URL('../fixtures/staging-adres-200357-history.json', import.meta.url), 'utf8'),
);

function lastMember() {
  let state = null;
  let member = null;
  for (const e of history) {
    ({ state, member } = applyEvent(state, e));
  }
  return member;
}

const has = (quads, s, p, o) =>
  quads.some((q) => q.subject.value === s && q.predicate.value === p && (o === undefined || q.object.value === o));
const objects = (quads, p) => quads.filter((q) => q.predicate.value === p).map((q) => q.object);

test('version member has type, version link, time and identifiers', () => {
  const m = lastMember();
  const quads = memberQuads(m);
  assert.ok(has(quads, m.puri, PREFIXES.rdf + 'type', PREFIXES.adres + 'Adres'));
  assert.ok(has(quads, m.puri, PREFIXES.dcterms + 'isVersionOf', 'https://data.vlaanderen.be/id/adres/200357'));
  assert.ok(has(quads, m.puri, PREFIXES.generiek + 'versieIdentificator', '2026-12-01T09:57:13+01:00'));
  const [time] = objects(quads, PREFIXES.prov + 'generatedAtTime');
  assert.equal(time.datatype.value, PREFIXES.xsd + 'dateTime');
  assert.equal(objects(quads, PREFIXES.ce + 'id')[0].value, m.ceId);
});

test('attributes follow the mapping table', () => {
  const quads = memberQuads(lastMember());
  const [status] = objects(quads, PREFIXES.adres + 'Adres.status');
  assert.equal(status.termType, 'NamedNode');
  assert.equal(status.value, 'https://data.vlaanderen.be/id/concept/adresstatus/inGebruik');
  const [official] = objects(quads, PREFIXES.adres + 'officieelToegekend');
  assert.equal(official.value, 'true');
  assert.equal(official.datatype.value, PREFIXES.xsd + 'boolean');
  const gml = objects(quads, PREFIXES.geo + 'asGML');
  assert.equal(gml.length, 2);
  assert.ok(gml.every((g) => g.datatype.value === PREFIXES.geo + 'gmlLiteral'));
  assert.ok(gml.some((g) => g.value.includes('EPSG/0/31370')));
  assert.equal(objects(quads, PREFIXES.rdf + 'type').filter((o) => o.value === PREFIXES.sf + 'Point').length, 2);
});

test('tombstone', () => {
  const m = { ...lastMember(), tombstone: true, attrs: {} };
  const quads = memberQuads(m);
  assert.ok(has(quads, m.puri, PREFIXES.rdf + 'type', TOMBSTONE_CLASS));
  assert.ok(!has(quads, m.puri, PREFIXES.rdf + 'type', PREFIXES.adres + 'Adres'));
  assert.ok(has(quads, m.puri, PREFIXES.as + 'formerType', PREFIXES.adres + 'Adres'));
  assert.ok(has(quads, m.puri, PREFIXES.as + 'deleted'));
  assert.ok(!has(quads, m.puri, PREFIXES.adres + 'huisnummer'));
});

test('stream description', () => {
  const quads = streamQuads();
  assert.ok(has(quads, STREAM_IRI, PREFIXES.ldes + 'versionDeleteObject', PREFIXES.as + 'Tombstone'));
  assert.ok(has(quads, STREAM_IRI, PREFIXES.rdf + 'type', PREFIXES.ldes + 'EventStream'));
});

test('two members never share blank nodes', () => {
  const a = lastMember();
  const b = { ...a, ceId: String(Number(a.ceId) + 1) };
  const blanks = (qs) => new Set(qs.flatMap((q) => [q.subject, q.object]).filter((t) => t.termType === 'BlankNode').map((t) => t.value));
  const A = blanks(memberQuads(a));
  const B = blanks(memberQuads(b));
  assert.ok(A.size > 0);
  assert.equal([...A].filter((x) => B.has(x)).length, 0);
});

test('unexpected value types are skipped, not thrown', () => {
  const m = { ...lastMember(), attrs: { huisnummer: 5, status: {}, officieelToegekend: 'x', 'positie.geometrie': 'nope' } };
  const quads = memberQuads(m);
  assert.ok(!has(quads, m.puri, PREFIXES.adres + 'huisnummer'));
});

test('unmappedAttributes', () => {
  assert.deepEqual(unmappedAttributes({ huisnummer: '1', foo: 2 }), ['foo']);
});

test('unsafe or non-http IRI values are skipped', () => {
  for (const status of ['https://e.x/a> <b', 'javascript:x']) {
    const m = { ...lastMember(), attrs: { status } };
    assert.ok(!has(memberQuads(m), m.puri, PREFIXES.adres + 'Adres.status'));
  }
});

test('droppedValues names mapped attributes whose value would not be written', () => {
  assert.deepEqual(droppedValues(lastMember().attrs), []);
  assert.deepEqual(
    droppedValues({
      huisnummer: 5,
      busnummer: 'A',
      status: 'javascript:x',
      heeftStraatnaam: ['https://e.x/1', 'https://e.x/a> <b'],
      officieelToegekend: 'x',
      'positie.methode': 'https://e.x/m',
      'positie.geometrie': [{ '@type': 'Punt', gml: '<x/>' }, 'nope'],
      foo: 1,
    }),
    ['huisnummer', 'status', 'heeftStraatnaam', 'officieelToegekend', 'positie.geometrie'],
  );
});

test('memberQuads refuses an unsafe subject or a non-numeric objectId', () => {
  assert.throws(() => memberQuads({ ...lastMember(), puri: 'https://e.x/a> <b' }), /IRI/);
  assert.throws(() => memberQuads({ ...lastMember(), objectId: '1/x' }), /objectId/);
});
