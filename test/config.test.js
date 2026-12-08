import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig, loadContextValue } from '../src/config.js';
import { createResolver } from '../src/discover.js';
import { loadJson } from '../src/rdf.js';

const SCHEMA = 'https://docs.basisregisters.staging-vlaanderen.be/schemas/feeds/wijzigingen/adres/2026-01-21/adres.json';
const baseDir = fileURLToPath(new URL('../contexts', import.meta.url));
const payloadDoc = loadJson(new URL('../contexts/adres-payload.jsonld', import.meta.url));

test('readConfig reads the shipped config', () => {
  const c = readConfig();
  assert.ok(c.baseDir.endsWith('/contexts'));
  assert.deepStrictEqual(c.envelope, []);
  assert.strictEqual(c.payload[SCHEMA], './adres-payload.jsonld');
});

test('readConfig rejects a bad shape', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfg-'));
  const bad = ['{}', '{"payload":{},"envelope":{}}', '{"payload":{"x":"http://a/b"}}'];
  bad.forEach((text, i) => {
    const path = join(dir, `bad${i}.json`);
    writeFileSync(path, text);
    assert.throws(() => readConfig(path), (e) => e.message.startsWith(path));
  });
});

test('loadContextValue accepts a path, an object, an array and a URL', async () => {
  assert.deepStrictEqual(await loadContextValue('./adres-payload.jsonld', { baseDir }), { '@context': payloadDoc['@context'] });
  assert.deepStrictEqual(await loadContextValue({ a: 'https://x/a' }, { baseDir }), { '@context': { a: 'https://x/a' } });
  const arr = await loadContextValue(['./adres-payload.jsonld', { a: 'https://x/a' }], { baseDir });
  assert.strictEqual(arr['@context'].length, 2);
  assert.deepStrictEqual(arr['@context'][1], { a: 'https://x/a' });
  let calls = 0;
  const fetchUrl = async () => { calls += 1; return { '@context': { b: 'https://x/b' } }; };
  const url = 'https://example.test/c.jsonld';
  assert.deepStrictEqual(await loadContextValue(url, { baseDir, fetchUrl }), { '@context': { b: 'https://x/b' } });
  await loadContextValue(url, { baseDir, fetchUrl });
  assert.strictEqual(calls, 1);
});

test('config URL failure is a warning', async () => {
  const config = { baseDir, envelope: [], payload: { S: 'https://example.test/down.jsonld' } };
  const res = await createResolver({ config, fetchUrl: async () => { throw new Error('HTTP 503'); } })('S');
  assert.strictEqual(res.via, null);
  assert.strictEqual(res.context, null);
  assert.match(res.warnings[0], /config context for S: HTTP 503/);
});
