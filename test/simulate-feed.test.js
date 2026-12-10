import { test } from 'node:test';
import assert from 'node:assert';
import { writeFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createFeedServer } from '../src/simulate-feed.js';

const dir = mkdtempSync(join(tmpdir(), 'sim-'));
const fixture = join(dir, 'events.json');
const ev = (id) => ({ specversion: '1.0', id: String(id), type: 't', source: 'https://example.org/s', data: { id } });
// Deliberately unsorted: the simulator sorts by numeric id.
writeFileSync(fixture, JSON.stringify([ev(10), ev(9), ev(100)]));

async function start(options) {
  const server = createFeedServer(options);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { address, port } = server.address();
  return { server, address, port, base: `http://127.0.0.1:${port}`, close: () => server.close() };
}
const opts = { mode: 'fixtures', fixtures: [fixture], pageSize: 2 };
const LINK_REL = 'rel="http://www.w3.org/ns/json-ld#context"; type="application/ld+json"';

test('pages of pageSize events, sorted by numeric id, with X-Page-Complete', async () => {
  const s = await start(opts);
  try {
    assert.strictEqual(s.address, '127.0.0.1');
    const p1 = await fetch(`${s.base}/adressen?pagina=1`);
    assert.strictEqual(p1.headers.get('content-type'), 'application/cloudevents-batch+json');
    assert.strictEqual(p1.headers.get('x-page-complete'), 'True');
    assert.deepStrictEqual((await p1.json()).map((e) => e.id), ['9', '10']);
    const p2 = await fetch(`${s.base}/adressen?pagina=2`);
    assert.strictEqual(p2.headers.get('x-page-complete'), 'False');
    assert.deepStrictEqual((await p2.json()).map((e) => e.id), ['100']);
    const p3 = await fetch(`${s.base}/adressen?pagina=3`);
    assert.strictEqual(p3.headers.get('x-page-complete'), 'False');
    assert.deepStrictEqual(await p3.json(), []);
  } finally { s.close(); }
});

test('ETag and 304 carry the same headers; Link uses the Host header', async () => {
  const s = await start(opts);
  try {
    // fetch cannot override Host, so use node:http for this request.
    const p2 = await new Promise((resolve, reject) => request(
      { host: '127.0.0.1', port: s.port, path: '/adressen?pagina=2', headers: { host: `host.docker.internal:${s.port}` } },
      (res) => { res.resume(); resolve({ headers: { get: (k) => res.headers[k] }, arrayBuffer: async () => {} }); },
    ).on('error', reject).end());
    const etag = p2.headers.get('etag');
    assert.match(etag, /^"[0-9a-f]{32}"$/);
    const link = `<http://host.docker.internal:${s.port}/contexts/envelope.jsonld>; ${LINK_REL}`;
    assert.strictEqual(p2.headers.get('link'), link);
    await p2.arrayBuffer();
    const again = await fetch(`${s.base}/adressen?pagina=2`, { headers: { 'if-none-match': etag } });
    assert.strictEqual(again.status, 304);
    assert.strictEqual(again.headers.get('etag'), etag);
    assert.strictEqual(again.headers.get('x-page-complete'), 'False');
    assert.match(again.headers.get('link'), /envelope\.jsonld>; rel=/);
    assert.strictEqual((await again.text()), '');
  } finally { s.close(); }
});

test('the Link target serves the envelope context', async () => {
  const s = await start(opts);
  try {
    const p = await fetch(`${s.base}/adressen?pagina=1`);
    const url = /<([^>]+)>/.exec(p.headers.get('link'))[1];
    assert.strictEqual(url, `http://127.0.0.1:${s.port}/contexts/envelope.jsonld`);
    const ctx = await fetch(url);
    assert.strictEqual(ctx.status, 200);
    assert.deepStrictEqual(await ctx.json(), JSON.parse(readFileSync(new URL('../contexts/envelope.jsonld', import.meta.url), 'utf8')));
  } finally { s.close(); }
});

test('bad pagina is 400, other paths are 404', async () => {
  const s = await start(opts);
  try {
    for (const q of ['', '?pagina=0', '?pagina=-1', '?pagina=abc', '?pagina=1.5']) {
      assert.strictEqual((await fetch(`${s.base}/adressen${q}`)).status, 400, q);
    }
    assert.strictEqual((await fetch(`${s.base}/a/b/c`)).status, 404);
    assert.strictEqual((await fetch(`${s.base}/adressen?pagina=1`, { method: 'POST' })).status, 405);
  } finally { s.close(); }
});

test('proxy mode forwards the key upstream and copies status, body and headers', async () => {
  const calls = [];
  const fetchUpstream = async (url, headers) => {
    calls.push({ url, headers });
    return { status: 200, body: '[{"id":"1"}]', headers: { 'x-page-complete': 'True', etag: '"abc"' } };
  };
  const s = await start({ mode: 'proxy', feed: 'adressen', fetchUpstream, apiKey: 'secret' });
  try {
    const r = await fetch(`${s.base}/adressen?pagina=7`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('x-page-complete'), 'True');
    assert.strictEqual(r.headers.get('etag'), '"abc"');
    assert.match(r.headers.get('link'), /^<http:\/\/127\.0\.0\.1:\d+\/contexts\/envelope\.jsonld>; rel=/);
    assert.strictEqual(await r.text(), '[{"id":"1"}]');
    assert.strictEqual(calls[0].url, 'https://api.basisregisters.staging-vlaanderen.be/v3/feeds/wijzigingen/adressen?pagina=7');
    assert.strictEqual(calls[0].headers['x-api-key'], 'secret');
    assert.strictEqual((await fetch(`${s.base}/gebouwen?pagina=1`)).status, 400);
  } finally { s.close(); }
});

test('link: false sends no Link header (the feed as it is today)', async () => {
  const s = await start({ ...opts, link: false });
  try {
    const p1 = await fetch(`${s.base}/adressen?pagina=1`);
    assert.strictEqual(p1.status, 200);
    assert.strictEqual(p1.headers.get('link'), null);
    assert.ok(p1.headers.get('etag'));
  } finally { s.close(); }
});

test('parseArgs listens on 127.0.0.1 by default and on --host when given', async () => {
  const { parseArgs } = await import('../src/simulate-feed.js');
  assert.strictEqual(parseArgs(['--fixtures', fixture]).host, '127.0.0.1');
  const parsed = parseArgs(['--fixtures', fixture, '--host', '0.0.0.0', '--port', '9000']);
  assert.strictEqual(parsed.host, '0.0.0.0');
  assert.strictEqual(parsed.options.port, 9000);
  assert.deepStrictEqual(parsed.options.fixtures, [fixture]);
  assert.throws(() => parseArgs(['--fixtures', fixture, '--host']), /--host needs a value/);
  assert.throws(() => parseArgs(['--proxy', 'adressen'], {}), /GRAR_API_KEY is not set/);
});
