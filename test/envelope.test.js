import { test } from 'node:test';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';
import { envelopeToQuads, envelopeDropped, loadJson } from '../src/rdf.js';

const CE = 'https://w3id.org/cloudevents#';
const CF = 'https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#';
const RDF_JSON = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#JSON';

const events = loadJson(fileURLToPath(new URL('../fixtures/adres-events.json', import.meta.url)));
const ctx = loadJson(fileURLToPath(new URL('../contexts/envelope.jsonld', import.meta.url)));
const create = events.find((e) => e.id === '5920028');
const quads = await envelopeToQuads(create, ctx);
const find = (p) => quads.filter((q) => q.predicate.value === p);

test('ce:type is the event type', () => {
  const [q] = find(CE + 'type');
  assert.strictEqual(q.object.value, 'basisregisters.address.create.v1');
});

test('cf extension attributes are mapped', () => {
  assert.strictEqual(find(CF + 'basisregisterseventtype')[0].object.value, 'AddressWasProposedV2');
  assert.strictEqual(find(CF + 'basisregisterscausationid')[0].object.value, '40e7efdb-b60d-5218-ac73-c319eb6c1132');
});

test('ce:data is an rdf:JSON literal holding the untouched payload', () => {
  const [q] = find(CE + 'data');
  assert.strictEqual(q.object.termType, 'Literal');
  assert.strictEqual(q.object.datatype.value, RDF_JSON);
  assert.strictEqual(JSON.parse(q.object.value).objectId, '31321111');
});

test('envelope predicates are ce:* plus exactly the two cf: extension attributes', () => {
  const preds = new Set(quads.map((q) => q.predicate.value));
  const cf = [...preds].filter((p) => p.startsWith(CF));
  assert.deepStrictEqual(new Set(cf), new Set([CF + 'basisregisterseventtype', CF + 'basisregisterscausationid']));
  const rest = [...preds].filter((p) => !p.startsWith(CF));
  assert.ok(rest.every((p) => p.startsWith(CE)), `unexpected predicates: ${rest.filter((p) => !p.startsWith(CE))}`);
});

test('inline @context cannot redefine protected envelope terms', async () => {
  const evil = { ...create, '@context': { data: 'http://evil/data' } };
  await assert.rejects(envelopeToQuads(evil, ctx), /protected/i);
});

const extensions = loadJson(fileURLToPath(new URL('../contexts/basisregisters-extensions.jsonld', import.meta.url)));
const withoutExtensions = () => {
  const { basisregisterseventtype, basisregisterscausationid, ...rest } = ctx['@context'];
  return rest;
};

test('extra envelope context adds terms', async () => {
  const combined = { '@context': [withoutExtensions(), extensions['@context']] };
  const q = await envelopeToQuads(create, combined);
  assert.strictEqual(q.filter((x) => x.predicate.value === CF + 'basisregisterseventtype')[0].object.value, 'AddressWasProposedV2');
  assert.deepStrictEqual(envelopeDropped(create, combined), []);
  assert.deepStrictEqual(envelopeDropped(create, { '@context': withoutExtensions() }).sort(), ['basisregisterscausationid', 'basisregisterseventtype']);
});

test('extra envelope context cannot redefine a protected term', async () => {
  const combined = { '@context': [ctx['@context'], { type: 'https://example.test/type' }] };
  await assert.rejects(envelopeToQuads(create, combined), /protected/i);
});
