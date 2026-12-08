import { test } from 'node:test';
import assert from 'node:assert';
import { DataFactory } from 'n3';
import { eventToRdf } from '../src/event-rdf.js';
import { loadJson } from '../src/rdf.js';
import { MAPPING } from '../src/address-versions/mapping.js';
import { readEvent, readCeId, valueKey } from '../src/address-versions/event-fields.js';

const { namedNode, blankNode, literal, quad } = DataFactory;
const CF = 'https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#';
const events = loadJson(new URL('../fixtures/adres-events.json', import.meta.url));
const byId = (id) => events.find((e) => e.id === id);

const envelopeWithExtensions = {
  '@context': [
    loadJson(new URL('../contexts/envelope.jsonld', import.meta.url))['@context'],
    loadJson(new URL('../contexts/basisregisters-extensions.jsonld', import.meta.url))['@context'],
  ],
};

test('eventType is null without the extension context', async () => {
  const r = readEvent(await eventToRdf(byId('5920028')));
  assert.equal(r.ok, true);
  assert.equal(r.fields.eventType, null);
});

test('create event: fields and attributes', async () => {
  const r = readEvent(await eventToRdf(byId('5920028'), { envelopeContext: envelopeWithExtensions }));
  assert.equal(r.ok, true);
  const f = r.fields;
  assert.equal(f.ceId, '5920028');
  assert.equal(f.objectId, '31321111');
  assert.equal(f.versieId, '2026-11-26T16:39:37+01:00');
  assert.equal(f.type, 'basisregisters.address.create.v1');
  assert.equal(f.eventType, 'AddressWasProposedV2');
  assert.match(f.time, /^2026-11-26T16:39:37/);
  const status = f.attributes.find((a) => a.cls === CF + 'status');
  assert.equal(status.nieuwe[0].termType, 'NamedNode');
  assert.deepEqual(status.oude, []);
  const geo = f.attributes.find((a) => a.cls === CF + 'positie.geometrie');
  assert.equal(geo.nieuwe.length, 2);
  assert.ok(geo.nieuwe.every((v) => v.termType === 'Point' && v.gml.termType === 'Literal'));
  assert.equal(new Set(geo.nieuwe.map(valueKey)).size, 2);
  assert.ok(valueKey(geo.nieuwe[0]).startsWith('POINT "'));
});

test('delete event has no attributes', async () => {
  const r = readEvent(await eventToRdf(byId('5920004')));
  assert.equal(r.ok, true);
  assert.equal(r.fields.attributes.length, 0);
});

test('event without objectId is not ok', async () => {
  const ev = structuredClone(byId('5920028'));
  const data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
  delete data.objectId;
  ev.data = typeof ev.data === 'string' ? JSON.stringify(data) : data;
  const r = readEvent(await eventToRdf(ev));
  assert.equal(r.ok, false);
  assert.match(r.detail, /lokaleIdentificator/);
});

test('malformed input never throws', () => {
  for (const input of [undefined, null, {}, { quads: [] }, { quads: 'x' }]) {
    const r = readEvent(input);
    assert.equal(r.ok, false);
    assert.equal(typeof r.detail, 'string');
  }
});

test('readCeId', async () => {
  assert.equal(readCeId(await eventToRdf(byId('5920028'))), '5920028');
  assert.equal(readCeId({ quads: [] }), null);
  assert.equal(readCeId(undefined), null);
  const two = await eventToRdf(byId('5920028'));
  two.quads.push(quad(blankNode('x'), namedNode('https://w3id.org/cloudevents#id'), literal('other')));
  assert.equal(readCeId(two), null);
});

test('non-point blank node passes through raw', async () => {
  const r = await eventToRdf(byId('5920028'));
  const attr = r.quads.find((q) => q.predicate.value === CF + 'attributen').object;
  const bn = blankNode('weird');
  r.quads.push(quad(attr, namedNode(CF + 'nieuweWaarde'), bn));
  const out = readEvent(r);
  assert.equal(out.ok, true);
  const all = out.fields.attributes.flatMap((a) => a.nieuwe);
  assert.ok(all.some((v) => v.termType === 'BlankNode' && v.value === 'weird'));
});

test('MAPPING has nine rows keyed by class IRI', () => {
  assert.equal(Object.keys(MAPPING).length, 9);
  const m = MAPPING[CF + 'positie.methode'];
  assert.deepEqual([m.naam, m.on, m.expect], ['positie.methode', 'position', 'iri']);
  assert.equal(MAPPING[CF + 'positie.geometrie'].expect, 'point');
  assert.equal(MAPPING[CF + 'huisnummer'].expect, 'string');
  assert.equal(MAPPING[CF + 'officieelToegekend'].expect, 'boolean');
});
