import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DataFactory } from 'n3';
import { applyEvent, basePuri } from '../src/address-versions/rules.js';
import { eventToRdf } from '../src/event-rdf.js';
import { readEvent } from '../src/address-versions/event-fields.js';
import {
  PREFIXES, STREAM_IRI, TOMBSTONE_CLASS, memberQuads, streamQuads,
} from '../src/address-versions/member.js';

const history = JSON.parse(
  readFileSync(new URL('../fixtures/staging-adres-200357-history.json', import.meta.url), 'utf8'),
);

async function lastMember() {
  let state = null;
  let member = null;
  for (const e of history) {
    const read = readEvent(await eventToRdf(e));
    assert.equal(read.ok, true, read.detail);
    ({ state, member } = applyEvent(state, read.fields));
  }
  return member;
}

const has = (quads, s, p, o) =>
  quads.some((q) => q.subject.value === s && q.predicate.value === p && (o === undefined || q.object.value === o));
const objects = (quads, p) => quads.filter((q) => q.predicate.value === p).map((q) => q.object);

test('version member has type, version link, time and identifiers', async () => {
  const m = await lastMember();
  const quads = memberQuads(m);
  assert.ok(has(quads, m.puri, PREFIXES.rdf + 'type', PREFIXES.adres + 'Adres'));
  assert.ok(has(quads, m.puri, PREFIXES.dcterms + 'isVersionOf', 'https://data.vlaanderen.be/id/adres/200357'));
  assert.ok(has(quads, m.puri, PREFIXES.generiek + 'versieIdentificator', '2026-12-01T09:57:13+01:00'));
  const [time] = objects(quads, PREFIXES.prov + 'generatedAtTime');
  assert.equal(time.datatype.value, PREFIXES.xsd + 'dateTime');
  assert.equal(objects(quads, PREFIXES.ce + 'id')[0].value, m.ceId);
});

test('attributes follow the mapping table', async () => {
  const quads = memberQuads(await lastMember());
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

test('tombstone', async () => {
  const m = { ...(await lastMember()), tombstone: true, quads: [] };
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

test('two members never share blank nodes', async () => {
  const a = await lastMember();
  const b = { ...a, ceId: String(Number(a.ceId) + 1) };
  const blanks = (qs) => new Set(qs.flatMap((q) => [q.subject, q.object]).filter((t) => t.termType === 'BlankNode').map((t) => t.value));
  const A = blanks(memberQuads(a));
  const B = blanks(memberQuads(b));
  assert.ok(A.size > 0);
  assert.equal([...A].filter((x) => B.has(x)).length, 0);
});

test('memberQuads refuses an unsafe subject or a non-numeric objectId', async () => {
  const last = await lastMember();
  assert.throws(() => memberQuads({ ...last, puri: 'https://e.x/a> <b' }), /IRI/);
  assert.throws(() => memberQuads({ ...last, objectId: '1/x' }), /objectId/);
});

test('memberQuads refuses an unsafe IRI object in the state quads', async () => {
  const last = await lastMember();
  const unsafe = DataFactory.quad(
    DataFactory.namedNode(basePuri(last.objectId)),
    DataFactory.namedNode(PREFIXES.adres + 'Adres.status'),
    DataFactory.namedNode('javascript:x'),
  );
  assert.throws(() => memberQuads({ ...last, quads: [...last.quads, unsafe] }), /unsafe IRI/);
});

test('the position and geometry nodes are relabelled per event, the base subject per version', async () => {
  const m = await lastMember();
  const quads = memberQuads(m);
  const pos = `b${m.ceId}_pos`;
  assert.ok(has(quads, m.puri, PREFIXES.adres + 'positie', pos));
  assert.ok(has(quads, m.puri, PREFIXES.dcterms + 'isVersionOf', basePuri(m.objectId)));
  assert.ok(!quads.some((q) => q.subject.value === basePuri(m.objectId)));
  const geometries = quads.filter((q) => q.subject.value === pos && q.predicate.value === PREFIXES.locn + 'geometry');
  assert.deepEqual(geometries.map((q) => q.object.value).sort(), [`b${m.ceId}_g0`, `b${m.ceId}_g1`]);
  assert.ok(quads.every((q) => q.subject.termType !== 'BlankNode' || q.subject.value.startsWith(`b${m.ceId}_`)));
});

test('no basisregisterseventtype triple when eventType is null', async () => {
  const m = await lastMember();
  const predicate = PREFIXES.cf + 'basisregisterseventtype';
  assert.equal(objects(memberQuads({ ...m, eventType: 'Some' }), predicate).length, 1);
  assert.equal(objects(memberQuads({ ...m, eventType: null }), predicate).length, 0);
  assert.equal(objects(memberQuads({ ...m, eventType: '' }), predicate).length, 0);
});

test('wasRevisionOf triple', async () => {
  const m = await lastMember();
  const plain = memberQuads({ ...m, revisionOf: null });
  assert.equal(objects(plain, PREFIXES.prov + 'wasRevisionOf').length, 0);
  const rev = 'https://data.vlaanderen.be/id/adres/200357/2026-01-01T00:00:00+01:00';
  const quads = memberQuads({ ...m, revisionOf: rev });
  assert.ok(has(quads, m.puri, PREFIXES.prov + 'wasRevisionOf', rev));
  assert.equal(objects(quads, PREFIXES.prov + 'wasRevisionOf')[0].termType, 'NamedNode');
  assert.throws(() => memberQuads({ ...m, revisionOf: 'javascript:x' }), /unsafe/);
});
