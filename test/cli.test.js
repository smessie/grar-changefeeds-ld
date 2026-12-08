import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { Parser } from 'n3';
import { loadJson } from '../src/rdf.js';
import { summarize } from '../src/summarize.js';
import { fetchPage, fetchPageWithHeaders } from '../src/fetch-page.js';
import { simulatedResolver } from '../src/simulate.js';
import { fetchSchema, fetchContext } from '../src/discover.js';

const load = (f) => loadJson(new URL(`../fixtures/${f}`, import.meta.url));
const events = load('adres-events.json');
const result = await summarize(events);

test('counts per event kind, nothing dropped, no errors', () => {
  assert.deepStrictEqual(result.counts, { create: 1, update: 1, delete: 1 });
  assert.deepStrictEqual(result.dropped, []);
  assert.deepStrictEqual(result.noContext, []);
  assert.deepStrictEqual(result.errors, []);
});

test('turtle has a comment line per event and parses', () => {
  assert.match(result.turtle, /^# ce:id 5920028 — create$/m);
  assert.match(result.turtle, /^# ce:id 5920004 — delete$/m);
  const quads = new Parser({ format: 'Turtle' }).parse(result.turtle);
  assert.ok(quads.length > 0);
});

test('blank nodes never collide between envelope/payload or across events', async () => {
  const bnodeCount = async (list) => {
    const quads = new Parser({ format: 'Turtle' }).parse((await summarize(list)).turtle);
    return new Set(quads.flatMap((q) => [q.subject, q.object]).filter((t) => t.termType === 'BlankNode').map((t) => t.value)).size;
  };
  const one = await bnodeCount([events[1]]);
  assert.ok(one > 1);
  assert.strictEqual(await bnodeCount([events[1], events[1]]), one * 2);
  // Envelope and payload of one event use disjoint label namespaces.
  const labels = (await summarize([events[1]])).turtle.match(/_:\w+/g);
  const env = new Set(labels.filter((l) => l.includes('env_')));
  const pay = new Set(labels.filter((l) => l.includes('pay_')));
  assert.ok(env.size > 0 && pay.size > 0);
  assert.ok([...env].every((l) => !pay.has(l)));
});

test('unknown dataschema is reported in noContext', async () => {
  const r = await summarize(load('adres-edge.json'));
  assert.deepStrictEqual(r.noContext, ['edge-2']);
});

test('a remote @context in an event is an error, other events continue', async () => {
  const evil = { ...events[1], id: 'evil', data: { ...events[1].data, '@context': 'https://example.org/evil.jsonld' } };
  const r = await summarize([evil, events[2]]);
  assert.strictEqual(r.errors.length, 1);
  assert.strictEqual(r.errors[0].id, 'evil');
  assert.match(r.errors[0].message, /refusing to fetch https:\/\/example\.org\/evil\.jsonld/);
  assert.deepStrictEqual(r.counts, { update: 1 });
});

test('fetchPage throws a clear error when GRAR_API_KEY is unset', async () => {
  const saved = process.env.GRAR_API_KEY;
  delete process.env.GRAR_API_KEY;
  try {
    await assert.rejects(fetchPage('adressen', 1), /GRAR_API_KEY/);
  } finally {
    if (saved !== undefined) process.env.GRAR_API_KEY = saved;
  }
});

test('the comment line has no event type and a correction keeps its kind', async () => {
  const r = await summarize([{ ...events[1], type: 'basisregisters.address.correction.update.v1' }]);
  assert.deepStrictEqual(r.counts, { 'correction.update': 1 });
  assert.match(r.turtle, /^# ce:id \d+ — correction\.update$/m);
});

test('control characters in event values cannot inject Turtle via the comment line', async () => {
  const bad = { ...events[1], id: 'x\n<http://evil> <http://evil> <http://evil> .', type: 'basisregisters.address.cre\rate.v1', basisregisterseventtype: 'a b' };
  const r = await summarize([bad]);
  const quads = new Parser({ format: 'Turtle' }).parse(r.turtle);
  assert.ok(!quads.some((q) => q.subject.value === 'http://evil'));
  assert.match(r.turtle, /^# ce:id x <http:\/\/evil> <http:\/\/evil> <http:\/\/evil> \. — cre ate$/m);
});

test('fetchPage never follows redirects (the API key must not leave the origin)', async () => {
  const DUMMY = 'dummy-key-for-redirect-test';
  let hits = 0;
  const target = createServer((req, res) => { hits++; res.end('[]'); });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  const origin = createServer((req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${target.address().port}/` });
    res.end();
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const saved = process.env.GRAR_API_KEY;
  process.env.GRAR_API_KEY = DUMMY;
  try {
    await assert.rejects(
      fetchPage('adressen', 1, `http://127.0.0.1:${origin.address().port}/`),
      (e) => !String(e.message).includes(DUMMY),
    );
    assert.strictEqual(hits, 0);
  } finally {
    if (saved !== undefined) process.env.GRAR_API_KEY = saved; else delete process.env.GRAR_API_KEY;
    origin.close();
    target.close();
  }
});

test('envelope keys without a term are reported in envelopeDropped', async () => {
  const r = await summarize([{ ...events[1], foo: 'bar', foo2: 1 }, { ...events[2], foo: 'baz' }]);
  assert.deepStrictEqual(r.envelopeDropped, ['basisregisterscausationid', 'basisregisterseventtype', 'foo', 'foo2']);
});

test('inline @context cannot redefine protected envelope terms', async () => {
  const evil = { ...events[1], id: 'evil2', '@context': { data: 'http://evil/data' } };
  const r = await summarize([evil]);
  assert.strictEqual(r.errors.length, 1);
  assert.strictEqual(r.errors[0].id, 'evil2');
  assert.ok(!r.turtle.includes('http://evil/data'));
  assert.deepStrictEqual(r.counts, {});
});

test('by default the configured contexts are the only discovery route', () => {
  assert.deepStrictEqual(result.discovery, { config: 3 });
  assert.deepStrictEqual(result.warnings, []);
});

for (const mode of ['x-jsonld-context', 'anchor']) {
  test(`simulated ${mode}: every event finds its context without the local table, same Turtle`, async () => {
    const r = await summarize(events, { resolve: simulatedResolver(mode) });
    const via = mode === 'anchor' ? 'link-anchor' : mode;
    assert.deepStrictEqual(r.discovery, { [via]: 3 });
    assert.deepStrictEqual(r.noContext, []);
    assert.deepStrictEqual(r.errors, []);
    assert.strictEqual(r.turtle, result.turtle);
  });
}

test('simulated discovery still reports an unknown dataschema as noContext', async () => {
  const r = await summarize(load('adres-edge.json'), { resolve: simulatedResolver('x-jsonld-context') });
  assert.deepStrictEqual(r.noContext, ['edge-2']);
  assert.strictEqual(r.discovery.none, 1);
});

test('fetchPageWithHeaders returns the Link header and page URL', async () => {
  const link = '<https://example.org/ctx.jsonld>; rel="http://www.w3.org/ns/json-ld#context"';
  const server = createServer((req, res) => { res.writeHead(200, { link, 'content-type': 'application/json' }); res.end('[]'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const saved = process.env.GRAR_API_KEY;
  process.env.GRAR_API_KEY = 'dummy';
  try {
    const base = `http://127.0.0.1:${server.address().port}/`;
    const page = await fetchPageWithHeaders('adressen', 7, base);
    assert.deepStrictEqual(page, { url: `${base}adressen?pagina=7`, link, events: [] });
  } finally {
    if (saved !== undefined) process.env.GRAR_API_KEY = saved; else delete process.env.GRAR_API_KEY;
    server.close();
  }
});

test('schemas and contexts are only fetched from allow-listed https hosts', async () => {
  await assert.rejects(fetchSchema('https://evil.example/adres.json'), /untrusted host/);
  await assert.rejects(fetchSchema('http://docs.basisregisters.staging-vlaanderen.be/x.json'), /untrusted host/);
  await assert.rejects(fetchContext('https://docs.basisregisters.staging-vlaanderen.be/ctx.jsonld'), /untrusted host/);
});

const runCli = (args) =>
  spawnSync(process.execPath, ['src/cli.js', ...args], { encoding: 'utf8', env: { ...process.env, GRAR_API_KEY: '' } });

test('--discover is required for schema fetching', () => {
  const res = runCli(['--file', 'fixtures/adres-events.json', 'discover-test']);
  assert.equal(res.status, 0, res.stderr);
  const summary = JSON.parse(res.stdout);
  assert.deepStrictEqual(summary.discovery, { config: 3 });
  assert.deepStrictEqual(summary.warnings, []);
});

test('bad --contexts file exits 1 with the path', () => {
  const res = runCli(['--file', 'fixtures/adres-events.json', '--contexts', 'does-not-exist.json']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /does-not-exist\.json/);
});

test('--contexts with extensions leaves envelopeDropped empty, the default config lists nothing extra yet', () => {
  const res = runCli(['--file', 'fixtures/adres-events.json', '--contexts', 'contexts/config-with-extensions.json', 'discover-test']);
  assert.equal(res.status, 0, res.stderr);
  assert.deepStrictEqual(JSON.parse(res.stdout).envelopeDropped, []);
});

test('--discover accepts several values and rejects unknown ones', () => {
  assert.equal(runCli(['--file', 'fixtures/adres-events.json', '--discover', 'anchor', 'x-jsonld-context', 'discover-test']).status, 0);
  const bad = runCli(['--file', 'fixtures/adres-events.json', '--discover', 'bogus']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Usage/);
});
