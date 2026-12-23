// The other GRAR change feeds (gebouw, gebouweenheid, gemeente, perceel, postinfo, straatnaam)
// share the payload shape of adres, and the default config maps their schemas to the same context.
// The events below are invented, shaped after GRAR's published JSON Schemas (2026-01-21).
import { test } from 'node:test';
import assert from 'node:assert';
import { payloadToQuads } from '../src/rdf.js';

const CF = 'https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#';
const G = 'https://data.vlaanderen.be/ns/generiek#';
const SF = 'http://www.opengis.net/ont/sf#';
const GEO = 'http://www.opengis.net/ont/geosparql#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const ID = 'https://data.vlaanderen.be/id/';
const CONCEPT = ID + 'concept/';
const schema = (n) => `https://docs.basisregisters.staging-vlaanderen.be/schemas/feeds/wijzigingen/${n}/2026-01-21/${n}.json`;

const event = (n, objectId, attributen, extra = {}) => ({
  dataschema: schema(n),
  data: { objectId, naamruimte: ID + n, versieId: '2026-12-01T10:00:00+01:00', ...extra, attributen },
});
const change = (naam, nieuweWaarde, oudeWaarde = null) => ({ naam, oudeWaarde, nieuweWaarde });

const withP = (res, p) => res.quads.filter((q) => q.predicate.value === p);
// The quads of the attribute node whose naam (mapped to rdf:type cf:<naam>) is `naam`.
const attr = (res, naam) => {
  for (const a of withP(res, CF + 'attribuut')) {
    const own = res.quads.filter((q) => q.subject.equals(a.object));
    if (own.some((q) => q.predicate.value === RDF + 'type' && q.object.value === CF + naam)) return own;
  }
  assert.fail(`no attribute node ${naam}`);
};
const values = (res, naam, which = 'nieuweWaarde') =>
  attr(res, naam).filter((q) => q.predicate.value === CF + which).map((q) => q.object);
const iris = (res, naam, which) => {
  const vs = values(res, naam, which);
  assert.ok(vs.length, `${naam} has a ${which ?? 'nieuweWaarde'}`);
  assert.ok(vs.every((v) => v.termType === 'NamedNode'), `${naam} values are IRIs`);
  return vs.map((v) => v.value).sort();
};
const clean = (res) => {
  assert.match(res.context, /wijzigingen-payload\.jsonld$/);
  assert.deepStrictEqual(res.dropped, []);
  assert.strictEqual(withP(res, G + 'lokaleIdentificator').length, 1);
};

test('gemeente: status is an IRI, names are language-tagged literals, languages stay strings', async () => {
  const res = await payloadToQuads(event('gemeente', '11002', [
    change('status', CONCEPT + 'gemeentestatus/inGebruik', CONCEPT + 'gemeentestatus/voorgesteld'),
    change('officieleTaal', ['nl'], []),
    change('faciliteitenTaal', ['fr', 'de'], []),
    change('gemeentenaam', [{ '@value': 'Antwerpen', '@language': 'nl' }, { '@value': 'Anvers', '@language': 'fr' }], []),
  ]));
  clean(res);
  assert.deepStrictEqual(iris(res, 'status'), [CONCEPT + 'gemeentestatus/inGebruik']);
  assert.deepStrictEqual(iris(res, 'status', 'oudeWaarde'), [CONCEPT + 'gemeentestatus/voorgesteld']);
  assert.deepStrictEqual(values(res, 'faciliteitenTaal').map((v) => v.value).sort(), ['de', 'fr']);
  const names = values(res, 'gemeentenaam').map((v) => `${v.value}@${v.language}`).sort();
  assert.deepStrictEqual(names, ['Antwerpen@nl', 'Anvers@fr']);
});

test('straatnaam: isToegekendDoor is an IRI; straatnaam and homoniemToevoeging are language-tagged', async () => {
  const res = await payloadToQuads(event('straatnaam', '70001', [
    change('status', CONCEPT + 'straatnaamstatus/voorgesteld'),
    change('straatnaam', [{ '@value': 'Kerkstraat', '@language': 'nl' }], []),
    change('homoniemToevoeging', [{ '@value': 'MO', '@language': 'nl' }], []),
    change('isToegekendDoor', ID + 'gemeente/11002'),
  ], { nisCodes: ['11002'] }));
  clean(res);
  assert.deepStrictEqual(iris(res, 'isToegekendDoor'), [ID + 'gemeente/11002']);
  assert.strictEqual(values(res, 'straatnaam')[0].language, 'nl');
  assert.strictEqual(values(res, 'homoniemToevoeging')[0].value, 'MO');
});

test('gebouw: geometrie.methode is an IRI, geometrie.geometrie becomes sf:Polygon nodes with gml', async () => {
  const gml = '<gml:Polygon srsName="https://www.opengis.net/def/crs/EPSG/0/31370"></gml:Polygon>';
  const res = await payloadToQuads(event('gebouw', '30001', [
    change('status', CONCEPT + 'gebouwstatus/gepland'),
    change('geometrie.methode', CONCEPT + '2Dgeometriemethode/ingeschetst'),
    change('geometrie.geometrie', [{ '@type': 'Polygoon', gml }]),
  ], { nisCodes: ['11002'] }));
  clean(res);
  assert.deepStrictEqual(iris(res, 'geometrie.methode'), [CONCEPT + '2Dgeometriemethode/ingeschetst']);
  const [node] = values(res, 'geometrie.geometrie');
  const own = res.quads.filter((q) => q.subject.equals(node));
  assert.ok(own.some((q) => q.predicate.value === RDF + 'type' && q.object.value === SF + 'Polygon'));
  const lit = own.find((q) => q.predicate.value === GEO + 'asGML').object;
  assert.strictEqual(lit.datatype.value, GEO + 'gmlLiteral');
});

test('gebouweenheid: functie, isDeelVan and toegekendAdres are IRIs, afwijkingVastgesteld a boolean', async () => {
  const res = await payloadToQuads(event('gebouweenheid', '40001', [
    change('isDeelVan', ID + 'gebouw/30001'),
    change('status', CONCEPT + 'gebouweenheidstatus/gepland'),
    change('functie', CONCEPT + 'gebouweenheidfunctie/nietGekend'),
    change('positie.methode', CONCEPT + 'geometriemethode/aangeduidDoorBeheerder'),
    change('positie.geometrie', [{ '@type': 'Punt', gml: '<gml:Point srsName="https://www.opengis.net/def/crs/EPSG/0/31370"><gml:pos>1 2</gml:pos></gml:Point>' }]),
    change('toegekendAdres', [ID + 'adres/1', ID + 'adres/2'], []),
    change('afwijkingVastgesteld', false),
  ], { nisCodes: ['11002'] }));
  clean(res);
  assert.deepStrictEqual(iris(res, 'isDeelVan'), [ID + 'gebouw/30001']);
  assert.deepStrictEqual(iris(res, 'functie'), [CONCEPT + 'gebouweenheidfunctie/nietGekend']);
  assert.deepStrictEqual(iris(res, 'toegekendAdres'), [ID + 'adres/1', ID + 'adres/2']);
  assert.strictEqual(values(res, 'afwijkingVastgesteld')[0].datatype.value, XSD + 'boolean');
});

test('perceel: toegekendAdres is a list of IRIs', async () => {
  const res = await payloadToQuads(event('perceel', '12345A0001/00B000', [
    change('status', CONCEPT + 'perceelstatus/gerealiseerd'),
    change('toegekendAdres', [ID + 'adres/3'], [ID + 'adres/1', ID + 'adres/2']),
  ], { nisCodes: ['11002'] }));
  clean(res);
  assert.deepStrictEqual(iris(res, 'toegekendAdres'), [ID + 'adres/3']);
  assert.deepStrictEqual(iris(res, 'toegekendAdres', 'oudeWaarde'), [ID + 'adres/1', ID + 'adres/2']);
});

test('postinfo: postnaam is language-tagged, isToegekendAan is an IRI', async () => {
  const res = await payloadToQuads(event('postinfo', '2000', [
    change('status', CONCEPT + 'postinfostatus/gerealiseerd'),
    change('postnaam', [{ '@value': 'ANTWERPEN', '@language': 'nl' }], []),
    change('isToegekendAan', ID + 'gemeente/11002'),
  ]));
  clean(res);
  assert.deepStrictEqual(iris(res, 'isToegekendAan'), [ID + 'gemeente/11002']);
  assert.strictEqual(values(res, 'postnaam')[0].language, 'nl');
});

test('a bare id on a reference attribute is reported as invalid-iri', async () => {
  const res = await payloadToQuads(event('gebouweenheid', '40001', [change('isDeelVan', '30001')], { nisCodes: [] }));
  assert.deepStrictEqual(res.dropped, ['isDeelVan:invalid-iri']);
});

// Transform events have their own schemas (<register>-transform.json) and data shape.
const transformEvent = (n, data) => ({ dataschema: schema(n).replace(`${n}.json`, `${n}-transform.json`), data });
const pairs = (res, p) => withP(res, CF + p).map((q) => q.object);

test('gemeente transform: vanId and naarId are IRIs', async () => {
  const res = await payloadToQuads(transformEvent('gemeente', { vanId: ID + 'gemeente/23024', naarId: ID + 'gemeente/23106' }));
  assert.deepStrictEqual(res.dropped, []);
  assert.deepStrictEqual(pairs(res, 'vanId').map((o) => [o.termType, o.value]), [['NamedNode', ID + 'gemeente/23024']]);
  assert.deepStrictEqual(pairs(res, 'naarId').map((o) => o.value), [ID + 'gemeente/23106']);
});

test('straatnaam transform: each of naarIds becomes a cf:naarId IRI', async () => {
  const res = await payloadToQuads(transformEvent('straatnaam', {
    vanId: ID + 'straatnaam/76428', naarIds: [ID + 'straatnaam/236669', ID + 'straatnaam/236670'], nisCodes: ['46003', '46030'],
  }));
  assert.deepStrictEqual(res.dropped, []);
  assert.deepStrictEqual(pairs(res, 'naarId').map((o) => o.value).sort(), [ID + 'straatnaam/236669', ID + 'straatnaam/236670']);
  assert.ok(pairs(res, 'naarId').every((o) => o.termType === 'NamedNode'));
  assert.strictEqual(pairs(res, 'nisCodes').length, 2);
});

test('adres transform: transformaties become cf:transformatie nodes with a vanId and naarId IRI each', async () => {
  const res = await payloadToQuads(transformEvent('adres', {
    transformaties: [{ vanId: ID + 'adres/26', naarId: ID + 'adres/27' }, { vanId: ID + 'adres/27', naarId: ID + 'adres/30' }],
    nisCodes: ['44021'],
  }));
  assert.deepStrictEqual(res.dropped, []);
  const nodes = pairs(res, 'transformatie');
  assert.strictEqual(nodes.length, 2);
  const pair = (node) => ['vanId', 'naarId'].map((p) => res.quads.find((q) => q.subject.equals(node) && q.predicate.value === CF + p).object.value);
  assert.deepStrictEqual(nodes.map(pair).sort(), [[ID + 'adres/26', ID + 'adres/27'], [ID + 'adres/27', ID + 'adres/30']]);
});

test('the production schema URLs map to the same context', async () => {
  const res = await payloadToQuads({
    dataschema: 'https://docs.basisregisters.vlaanderen.be/schemas/feeds/wijzigingen/gemeente/2026-01-21/gemeente-transform.json',
    data: { vanId: ID + 'gemeente/23024', naarId: ID + 'gemeente/23106' },
  });
  assert.match(res.context, /wijzigingen-payload\.jsonld$/);
  assert.strictEqual(pairs(res, 'vanId').length, 1);
});
