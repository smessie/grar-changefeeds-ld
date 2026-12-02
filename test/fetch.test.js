import { test } from 'node:test';
import assert from 'node:assert';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fetchHistory, fetchDetail } from '../src/fetch-page.js';

process.env.GRAR_API_KEY = 'test-key';

const history = JSON.parse(readFileSync(new URL('../fixtures/staging-adres-200357-history.json', import.meta.url), 'utf8'));

// Starts a local server; `handler` gets (req, res). Returns { base, seen, close }.
async function serve(handler) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    handler(req, res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}/`, seen, close: () => server.close() };
}

test('fetchHistory hits adressen/{id} with the key header', async () => {
  const s = await serve((req, res) => res.end(JSON.stringify(history)));
  try {
    const result = await fetchHistory('200357', s.base);
    assert.strictEqual(s.seen.length, 1);
    assert.strictEqual(s.seen[0].url, '/adressen/200357');
    assert.strictEqual(s.seen[0].headers['x-api-key'], 'test-key');
    assert.deepStrictEqual(result, history);
  } finally { s.close(); }
});

test('fetchDetail asks for ld+json', async () => {
  const s = await serve((req, res) => res.end('{"a":1}'));
  try {
    const result = await fetchDetail('200357', s.base);
    assert.strictEqual(s.seen[0].url, '/200357');
    assert.strictEqual(s.seen[0].headers.accept, 'application/ld+json');
    assert.strictEqual(s.seen[0].headers['x-api-key'], 'test-key');
    assert.deepStrictEqual(result, { a: 1 });
  } finally { s.close(); }
});

test('rejects non-numeric objectId', async () => {
  const s = await serve((req, res) => res.end('[]'));
  try {
    await assert.rejects(fetchHistory('1/../x', s.base), /numeric/);
    await assert.rejects(fetchDetail('1?a=b', s.base), /numeric/);
    assert.strictEqual(s.seen.length, 0);
  } finally { s.close(); }
});

test('refuses redirects', async () => {
  const target = await serve((req, res) => res.end('[]'));
  const origin = await serve((req, res) => { res.statusCode = 302; res.setHeader('location', target.base); res.end(); });
  try {
    await assert.rejects(fetchHistory('200357', origin.base));
    assert.strictEqual(target.seen.length, 0);
  } finally { origin.close(); target.close(); }
});
