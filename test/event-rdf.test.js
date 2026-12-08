import { test } from 'node:test';
import assert from 'node:assert';
import { eventToRdf, eventsToRdf } from '../src/event-rdf.js';
import { createResolver } from '../src/discover.js';
import { loadJson } from '../src/rdf.js';

const CE = 'https://w3id.org/cloudevents#';
const G = 'https://data.vlaanderen.be/ns/generiek#';
const load = (f) => loadJson(new URL(`../fixtures/${f}`, import.meta.url));
const events = load('adres-events.json');
const edge = load('adres-edge.json');
const create = events.find((e) => e.id === '5920028');
const resolve = createResolver();
const has = (quads, p, o) => quads.some((q) => q.predicate.value === p && (o === undefined || q.object.value === o));
const labels = (quads) => new Set(quads.flatMap((q) => [q.subject, q.object]).filter((t) => t.termType === 'BlankNode').map((t) => t.value));

test('create event: envelope and payload quads, via config', async () => {
  const r = await eventToRdf(create, { resolve });
  assert.equal(r.via, 'config');
  assert.equal(r.error, null);
  assert.equal(r.sourceId, '5920028');
  assert.ok(has(r.quads, CE + 'id', '5920028'));
  assert.ok(has(r.quads, G + 'lokaleIdentificator', '31321111'));
});

test('unknown dataschema: envelope only, no error', async () => {
  const r = await eventToRdf(edge.find((e) => e.id === 'edge-2'), { resolve });
  assert.equal(r.via, null);
  assert.equal(r.error, null);
  assert.ok(has(r.quads, CE + 'id', 'edge-2'));
  assert.ok(!r.quads.some((q) => q.predicate.value.startsWith(G)));
});

test('an embedded @context is refused and reported', async () => {
  const bad = structuredClone(create);
  bad.data['@context'] = 'https://example.org/x';
  const r = await eventToRdf(bad, { resolve });
  assert.match(r.error, /refusing/);
  assert.deepEqual(r.quads, []);
  assert.equal(r.sourceId, '5920028');
});

test('two events share no blank-node label, also across separate calls', async () => {
  const [a, b] = await eventsToRdf([create, events[0]], { resolve });
  const c = await eventsToRdf([create], { resolve });
  const d = await eventToRdf(create, { resolve });
  const sets = [a, b, c[0], d].map((r) => labels(r.quads));
  assert.ok(sets[0].size > 0);
  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      assert.ok(![...sets[i]].some((l) => sets[j].has(l)), `events ${i} and ${j} share a label`);
    }
  }
});

test('dropped passes through', async () => {
  const odd = structuredClone(create);
  odd.data.attributen[0].naam = 'onbekend';
  const r = await eventToRdf(odd, { resolve });
  assert.ok(r.dropped.includes('naam:onbekend'));
});

test('warnings of the resolver are passed through', async () => {
  const resolve = async () => ({ context: null, via: null, source: null, warnings: ['schema x: HTTP 503'] });
  const r = await eventToRdf(edge.find((e) => e.id === 'edge-2'), { resolve });
  assert.deepEqual(r.warnings, ['schema x: HTTP 503']);
  assert.equal(r.via, null);
  assert.deepEqual((await eventToRdf(create, { resolve: createResolver() })).warnings, []);
});

test('data null sets annulled without a lookup', async () => {
  const resolve = async () => {
    throw new Error('resolver must not be called');
  };
  const annulled = { specversion: '1.0', id: '7001', type: 'basisregisters.address.update.v1', subject: 'https://data.vlaanderen.be/id/adres/4711', data: null };
  const r = await eventToRdf(annulled, { resolve });
  assert.equal(r.annulled, true);
  assert.equal(r.error, null);
  assert.equal(r.via, null);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.dropped, []);
  assert.ok(has(r.quads, CE + 'id', '7001'));
  assert.equal((await eventToRdf(create, { resolve: createResolver() })).annulled, false);
});
