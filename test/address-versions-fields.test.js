import { test } from 'node:test';
import assert from 'node:assert';
import { DataFactory } from 'n3';
import { eventToRdf } from '../src/event-rdf.js';
import { loadJson } from '../src/rdf.js';
import { MAPPING } from '../src/address-versions/mapping.js';
import { readEvent, readEnvelope, readCeId, valueKey } from '../src/address-versions/event-fields.js';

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

const ST = 'https://data.vlaanderen.be/id/concept/adresstatus/';
const adresContext = { context: loadJson(new URL('../contexts/wijzigingen-payload.jsonld', import.meta.url)), source: 'wijzigingen-payload.jsonld' };
const correction = (data, over = {}) => ({
  specversion: '1.0',
  id: '900',
  time: '2026-08-02T09:00:00.1+02:00',
  type: 'basisregisters.address.correction.update.v1',
  source: 'https://example.org/feed',
  datacontenttype: 'application/json',
  dataschema: 'https://example.org/schemas/adres-correctie.json',
  subject: 'https://data.vlaanderen.be/id/adres/4711',
  data,
  ...over,
});
const correctionData = {
  objectId: '4711',
  naamruimte: 'https://data.vlaanderen.be/id/adres',
  versieId: '2026-08-02T09:00:00+02:00',
  nisCodes: ['11001'],
  invloedOpHuidigeToestand: true,
  correctieCategorie: 'inhoudCorrectie',
  corrigeert: { id: '77', time: '2026-07-29T16:28:05+02:00' },
  attributen: [{ naam: 'status', oudeWaarde: ST + 'voorgesteld', foutieveWaarde: ST + 'gehistoreerd', nieuweWaarde: ST + 'inGebruik' }],
};
const rdfOf = (event) => eventToRdf(event, { resolve: async () => adresContext });

test('readEvent reads correction fields', async () => {
  const r = readEvent(await rdfOf(correction(correctionData)));
  assert.equal(r.ok, true);
  assert.equal(r.fields.invloed, true);
  assert.equal(r.fields.categorie, 'inhoudCorrectie');
  assert.equal(r.fields.corrigeertVersieId, '2026-07-29T16:28:05+02:00');
  const a = r.fields.attributes[0];
  assert.equal(a.foute[0].value, ST + 'gehistoreerd');
  assert.equal(a.nieuwe[0].value, ST + 'inGebruik');
});

test('invloed is false for false and null when absent; plain events have no correction fields', async () => {
  const no = readEvent(await rdfOf(correction({ ...correctionData, invloedOpHuidigeToestand: false })));
  assert.equal(no.fields.invloed, false);
  const { invloedOpHuidigeToestand, corrigeert, correctieCategorie, ...plain } = correctionData;
  const r = readEvent(await rdfOf(correction(plain)));
  assert.equal(r.fields.invloed, null);
  assert.equal(r.fields.categorie, null);
  assert.equal(r.fields.corrigeertVersieId, null);
  assert.deepEqual(r.fields.attributes[0].foute.length, 1);
  const upd = readEvent(await eventToRdf(byId('5920031')));
  assert.deepEqual(upd.fields.attributes.map((x) => x.foute), [[], [], []]);
});

test('missing versieId is null, not an error', async () => {
  const { versieId, ...rest } = correctionData;
  const r = readEvent(await rdfOf(correction(rest)));
  assert.equal(r.ok, true);
  assert.equal(r.fields.versieId, null);
});

test('readEnvelope reads type and dataschema', async () => {
  const e = correction(correctionData);
  assert.deepEqual(readEnvelope(await rdfOf(e)), { ceId: '900', type: e.type, dataschema: e.dataschema });
  assert.deepEqual(readEnvelope({ quads: [] }), { ceId: null, type: null, dataschema: null });
});

test('more than one versieId makes the event unreadable', async () => {
  const r = await eventToRdf(byId('5920028'));
  const root = r.quads.find((q) => q.predicate.value === 'https://data.vlaanderen.be/ns/generiek#versieIdentificator').subject;
  r.quads.push(quad(root, namedNode('https://data.vlaanderen.be/ns/generiek#versieIdentificator'), literal('other')));
  const out = readEvent(r);
  assert.equal(out.ok, false);
  assert.match(out.detail, /versieIdentificator/);
});
