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
// Attribute nodes (objects of cf:attributen) as { naam, quads-of-node }.
const attr = (res, naam) => {
  for (const a of withP(res.quads, CF + 'attributen')) {
    const own = res.quads.filter((q) => q.subject.equals(a.object));
    if (own.some((q) => q.predicate.value === CF + 'naam' && q.object.value === naam)) return own;
  }
  assert.fail(`no attribute node ${naam}`);
};

test('selects the address payload context by dataschema', () => {
  assert.match(create.context, /adres-payload\.jsonld$/);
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

test('URI-valued strings stay literals (limitation: not IRIs)', () => {
  const n = withP(attr(create, 'status'), CF + 'nieuweWaarde')[0].object;
  assert.strictEqual(n.termType, 'Literal');
  assert.strictEqual(n.value, 'https://data.vlaanderen.be/id/concept/adresstatus/voorgesteld');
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
  assert.strictEqual(withP(create.quads, RDF_TYPE).filter((q) => q.object.value.startsWith(CF)).length, 0);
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
  ev.data['@context'] = { naam: 'http://evil/naam' };
  await assert.rejects(payloadToQuads(ev), /protected/i);
});
