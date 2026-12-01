import { test } from 'node:test';
import assert from 'node:assert';
import { envelopeToQuads, loadJson } from '../src/rdf.js';

const CE = 'https://w3id.org/cloudevents#';
const CF = 'https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#';
const RDF_JSON = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#JSON';

const events = loadJson('fixtures/adres-events.json');
const ctx = loadJson('contexts/envelope.jsonld');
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

test('no payload leaks into cf: predicates', () => {
  const cf = quads.map((q) => q.predicate.value).filter((p) => p.startsWith(CF));
  assert.deepStrictEqual(new Set(cf), new Set([CF + 'basisregisterseventtype', CF + 'basisregisterscausationid']));
});
