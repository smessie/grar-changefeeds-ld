import { test } from 'node:test';
import assert from 'node:assert';
import { payloadToQuads, loadJson } from '../src/rdf.js';

const G = 'https://data.vlaanderen.be/ns/generiek#';
const CF = 'https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#';
const GEO = 'http://www.opengis.net/ont/geosparql#';
const SF = 'http://www.opengis.net/ont/sf#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

const load = (f) => loadJson(new URL(`../fixtures/${f}`, import.meta.url));
const events = load('adres-events.json');
const edge = load('adres-edge.json');
const byId = (list, id) => list.find((e) => e.id === id);

const create = await payloadToQuads(byId(events, '5920028'));
const update = await payloadToQuads(byId(events, '5920031'));
const del = await payloadToQuads(byId(events, '5920004'));
const busnummer = await payloadToQuads(byId(edge, 'edge-1'));
const unknown = await payloadToQuads(byId(edge, 'edge-2'));

const withP = (quads, p) => quads.filter((q) => q.predicate.value === p);
// The quads of the attribute node (object of cf:attributen) whose naam (mapped to rdf:type cf:<naam>) is `naam`.
const attr = (res, naam) => {
  for (const a of withP(res.quads, CF + 'attributen')) {
    const own = res.quads.filter((q) => q.subject.equals(a.object));
    if (own.some((q) => q.predicate.value === RDF_TYPE && q.object.value === CF + naam)) return own;
  }
  assert.fail(`no attribute node ${naam}`);
};

test('selects the address payload context by dataschema', () => {
  assert.match(create.context, /wijzigingen-payload\.jsonld$/);
});

test('maps identifier and nisCodes', () => {
  assert.strictEqual(withP(create.quads, G + 'lokaleIdentificator')[0].object.value, '31321111');
  assert.strictEqual(withP(create.quads, CF + 'nisCodes')[0].object.value, '23100');
  assert.strictEqual(withP(create.quads, G + 'naamruimte')[0].object.datatype.value, XSD + 'anyURI');
  assert.strictEqual(withP(create.quads, G + 'versieIdentificator')[0].object.datatype.value, XSD + 'string');
});

test('boolean nieuweWaarde becomes xsd:boolean', () => {
  const n = withP(attr(create, 'officieelToegekend'), CF + 'nieuweWaarde')[0].object;
  assert.strictEqual(n.value, 'true');
  assert.strictEqual(n.datatype.value, XSD + 'boolean');
});

test('geometry values become sf:Point nodes with typed gml literals', () => {
  const geom = attr(create, 'positie.geometrie');
  const nodes = withP(geom, CF + 'nieuweWaarde').map((q) => q.object);
  assert.strictEqual(nodes.length, 2);
  for (const n of nodes) {
    assert.strictEqual(n.termType, 'BlankNode');
    assert.ok(create.quads.some((q) => q.subject.equals(n) && q.predicate.value === RDF_TYPE && q.object.value === SF + 'Point'));
    const [gml] = create.quads.filter((q) => q.subject.equals(n) && q.predicate.value === GEO + 'asGML');
    assert.strictEqual(gml.object.datatype.value, GEO + 'gmlLiteral');
  }
  const srs = nodes.map((n) => create.quads.find((q) => q.subject.equals(n) && q.predicate.value === GEO + 'asGML').object.value);
  assert.ok(srs.some((v) => v.includes('EPSG/0/31370')));
  assert.ok(srs.some((v) => v.includes('EPSG/0/3812')));
});

test('naam becomes the rdf:type of the attribute node, so cf:naam is no longer emitted', () => {
  assert.strictEqual(withP(create.quads, CF + 'naam').length, 0);
  const types = withP(create.quads, RDF_TYPE).map((q) => q.object.value).filter((v) => v.startsWith(CF)).sort();
  assert.ok(types.includes(CF + 'heeftStraatnaam'));
  assert.ok(types.includes(CF + 'positie.geometrie'));
});

test('URI-valued attributes become IRIs, via the context scoped to their naam', () => {
  for (const naam of ['status', 'heeftStraatnaam', 'positie.methode', 'positie.specificatie']) {
    const n = withP(attr(create, naam), CF + 'nieuweWaarde')[0].object;
    assert.strictEqual(n.termType, 'NamedNode', naam);
    assert.match(n.value, /^https:\/\/data\.vlaanderen\.be\/id\//);
  }
  assert.strictEqual(withP(attr(create, 'status'), CF + 'nieuweWaarde')[0].object.value,
    'https://data.vlaanderen.be/id/concept/adresstatus/voorgesteld');
});

test('oudeWaarde of a URI-valued attribute becomes an IRI too', () => {
  const o = withP(attr(update, 'positie.methode'), CF + 'oudeWaarde')[0].object;
  assert.strictEqual(o.termType, 'NamedNode');
});

test('heeftPostinfo becomes an IRI', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data.attributen = [{ naam: 'heeftPostinfo', oudeWaarde: null, nieuweWaarde: 'https://data.vlaanderen.be/id/postinfo/1630' }];
  const n = withP(attr(await payloadToQuads(ev), 'heeftPostinfo'), CF + 'nieuweWaarde')[0].object;
  assert.strictEqual(n.termType, 'NamedNode');
  assert.strictEqual(n.value, 'https://data.vlaanderen.be/id/postinfo/1630');
});

test('huisnummer and busnummer stay plain strings, with leading zeros kept', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data.attributen = [
    { naam: 'huisnummer', oudeWaarde: null, nieuweWaarde: '007' },
    { naam: 'busnummer', oudeWaarde: null, nieuweWaarde: '001' },
  ];
  const res = await payloadToQuads(ev);
  for (const [naam, value] of [['huisnummer', '007'], ['busnummer', '001']]) {
    const n = withP(attr(res, naam), CF + 'nieuweWaarde')[0].object;
    assert.strictEqual(n.termType, 'Literal');
    assert.strictEqual(n.value, value);
    assert.strictEqual(n.datatype.value, XSD + 'string');
  }
  assert.deepStrictEqual(res.dropped, []);
});

test('an unknown naam is reported as naam:<value>; its values stay literals and its node is untyped', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data.attributen = [{ naam: 'onbekend', oudeWaarde: null, nieuweWaarde: 'https://data.vlaanderen.be/id/x/1' }];
  const res = await payloadToQuads(ev);
  assert.deepStrictEqual(res.dropped, ['naam:onbekend']);
  const [a] = withP(res.quads, CF + 'attributen');
  const own = res.quads.filter((q) => q.subject.equals(a.object));
  assert.strictEqual(withP(own, RDF_TYPE).length, 0);
  assert.strictEqual(withP(own, CF + 'nieuweWaarde')[0].object.termType, 'Literal');
});

test('an embedded @context inside an attribute is refused', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data.attributen[0]['@context'] = { nieuweWaarde: 'http://evil/p' };
  await assert.rejects(payloadToQuads(ev), /refusing an embedded @context at data\.attributen\[0\]/);
});

test('update keeps both oudeWaarde and nieuweWaarde', () => {
  const a = attr(update, 'positie.methode');
  assert.strictEqual(withP(a, CF + 'oudeWaarde').length, 1);
  assert.strictEqual(withP(a, CF + 'nieuweWaarde').length, 1);
});

test('delete with empty attributen yields no cf:attributen and nothing dropped', () => {
  assert.strictEqual(withP(del.quads, CF + 'attributen').length, 0);
  assert.deepStrictEqual(del.dropped, []);
  assert.strictEqual(withP(del.quads, G + 'lokaleIdentificator')[0].object.value, '31320660');
});

test('null value is silently lost (limitation): busnummer has oudeWaarde only', () => {
  const a = attr(busnummer, 'busnummer');
  assert.strictEqual(withP(a, CF + 'oudeWaarde')[0].object.value, 'A');
  assert.strictEqual(withP(a, CF + 'nieuweWaarde').length, 0);
  // null is a known term, so it is not reported as dropped either
  assert.deepStrictEqual(busnummer.dropped, []);
});

test('payload root is untyped (limitation: context cannot type the root)', () => {
  const [root] = withP(create.quads, G + 'lokaleIdentificator').map((q) => q.subject);
  assert.strictEqual(create.quads.filter((q) => q.subject.equals(root) && q.predicate.value === RDF_TYPE).length, 0);
});

test('known payload reports no dropped keys', () => {
  assert.deepStrictEqual(create.dropped, []);
});

test('reports unknown payload keys as dropped (plain key names)', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data.extra = 'x';
  ev.data.attributen[0].nieuw = 'y';
  const res = await payloadToQuads(ev);
  assert.deepStrictEqual([...res.dropped].sort(), ['extra', 'nieuw']);
});

test('unknown dataschema yields no context and no quads', () => {
  assert.strictEqual(unknown.context, null);
  assert.strictEqual(unknown.quads.length, 0);
  assert.deepStrictEqual(unknown.dropped, []);
});

test('a remote @context in data is refused without network access', async () => {
  const evil = { ...byId(events, '5920028'), data: { '@context': 'https://example.org/evil.jsonld', objectId: '1' } };
  await assert.rejects(payloadToQuads(evil), /refusing to fetch https:\/\/example\.org\/evil\.jsonld/);
});

test('empty list is absent in RDF (limitation): oudeWaarde kept, nieuweWaarde gone, nothing dropped', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data.attributen = [{ naam: 'positie.geometrie', oudeWaarde: [{ '@type': 'Punt', gml: '<gml:Point/>' }], nieuweWaarde: [] }];
  const res = await payloadToQuads(ev);
  const a = attr(res, 'positie.geometrie');
  assert.strictEqual(withP(a, CF + 'oudeWaarde').length, 1);
  assert.strictEqual(withP(a, CF + 'nieuweWaarde').length, 0);
  assert.deepStrictEqual(res.dropped, []);
});

test('unmapped @type values are reported as @type:<value>; mapped and absolute ones are not', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data.attributen = [
    { naam: 'positie.geometrie', nieuweWaarde: [{ '@type': 'Lijn', gml: 'x' }, { '@type': 'Punt', gml: 'y' }, { '@type': 'http://example.org/T', gml: 'z' }] },
  ];
  const res = await payloadToQuads(ev);
  assert.deepStrictEqual(res.dropped, ['@type:Lijn']);
});

test('compact-IRI keys with a prefix defined in the context are not dropped', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data['cf:foo'] = 'x';
  ev.data['nope:foo'] = 'y';
  const res = await payloadToQuads(ev);
  assert.deepStrictEqual(res.dropped, ['nope:foo']);
});

test('inline @context in data cannot redefine protected payload terms', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data['@context'] = { objectId: 'http://evil/id' };
  await assert.rejects(payloadToQuads(ev), /protected/i);
});

test('a non-IRI value for an IRI attribute is reported as <naam>:invalid-iri', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data.attributen = [{ naam: 'status', oudeWaarde: null, nieuweWaarde: 'voorgesteld' }];
  assert.deepStrictEqual((await payloadToQuads(ev)).dropped, ['status:invalid-iri']);
  ev.data.attributen = [{ naam: 'heeftStraatnaam', oudeWaarde: 'x', nieuweWaarde: null }];
  assert.deepStrictEqual((await payloadToQuads(ev)).dropped, ['heeftStraatnaam:invalid-iri']);
});

test('an IRI with whitespace is reported as <naam>:invalid-iri (jsonld would drop it silently)', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data.attributen = [{ naam: 'heeftPostinfo', oudeWaarde: null, nieuweWaarde: 'https://x/a b' }];
  assert.deepStrictEqual((await payloadToQuads(ev)).dropped, ['heeftPostinfo:invalid-iri']);
});

test('an IRI with whitespace as a list item is reported as <naam>:invalid-iri', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data.attributen = [{ naam: 'heeftPostinfo', oudeWaarde: null, nieuweWaarde: ['https://x/1', 'https://x/a b'] }];
  assert.deepStrictEqual((await payloadToQuads(ev)).dropped, ['heeftPostinfo:invalid-iri']);
});

test('a non-IRI string on a string attribute is not reported', async () => {
  const ev = structuredClone(byId(events, '5920031'));
  ev.data.attributen = [{ naam: 'huisnummer', oudeWaarde: null, nieuweWaarde: '7' }];
  assert.deepStrictEqual((await payloadToQuads(ev)).dropped, []);
});

const ST = 'https://data.vlaanderen.be/id/concept/adresstatus/';
const adresContext = { context: loadJson(new URL('../contexts/wijzigingen-payload.jsonld', import.meta.url)), source: 'wijzigingen-payload.jsonld' };
const correctionEvent = (data) => ({ id: 'c-1', type: 'basisregisters.address.correction.update.v1', data });

test('correction fields become RDF', async () => {
  const res = await payloadToQuads(
    correctionEvent({
      objectId: '4711',
      naamruimte: 'https://data.vlaanderen.be/id/adres',
      versieId: '2026-08-02T09:00:00+02:00',
      nisCodes: ['11001'],
      invloedOpHuidigeToestand: true,
      reden: 'Status was set wrongly',
      correctieCategorie: 'inhoudCorrectie',
      corrigeert: { id: '77', time: '2026-07-29T16:28:05+02:00' },
      attributen: [
        { naam: 'status', oudeWaarde: ST + 'voorgesteld', foutieveWaarde: ST + 'gehistoreerd', nieuweWaarde: ST + 'inGebruik' },
      ],
    }),
    { resolved: adresContext },
  );
  assert.deepStrictEqual(res.dropped, []);
  const foutieve = withP(attr(res, 'status'), CF + 'foutieveWaarde')[0].object;
  assert.strictEqual(foutieve.termType, 'NamedNode');
  assert.strictEqual(foutieve.value, ST + 'gehistoreerd');
  const invloed = withP(res.quads, CF + 'invloedOpHuidigeToestand')[0].object;
  assert.strictEqual(invloed.value, 'true');
  assert.strictEqual(invloed.datatype.value, XSD + 'boolean');
  assert.strictEqual(withP(res.quads, CF + 'reden')[0].object.value, 'Status was set wrongly');
  assert.strictEqual(withP(res.quads, CF + 'correctieCategorie')[0].object.value, 'inhoudCorrectie');
  assert.strictEqual(withP(res.quads, CF + 'corrigeertVersieId')[0].object.value, '2026-07-29T16:28:05+02:00');
  assert.strictEqual(withP(res.quads, CF + 'corrigeertId')[0].object.value, '77');
  assert.strictEqual(withP(res.quads, G + 'versieIdentificator').length, 1);
});

test('transformatie ids are IRIs', async () => {
  const res = await payloadToQuads(
    correctionEvent({
      versieId: '2026-08-02T09:00:00+02:00',
      correctieCategorie: 'gemistEvent',
      corrigeert: { id: '78', time: '2026-07-30T10:00:00+02:00' },
      transformatie: { vanId: 'https://data.vlaanderen.be/id/adres/4711', naarId: 'https://data.vlaanderen.be/id/adres/4712' },
      attributen: [],
    }),
    { resolved: adresContext },
  );
  assert.deepStrictEqual(res.dropped, []);
  for (const [p, v] of [['vanId', '4711'], ['naarId', '4712']]) {
    const o = withP(res.quads, CF + p)[0].object;
    assert.strictEqual(o.termType, 'NamedNode');
    assert.strictEqual(o.value, 'https://data.vlaanderen.be/id/adres/' + v);
  }
});
