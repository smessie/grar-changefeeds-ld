import { test } from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig, loadContextValue, envelopeContextOf } from '../src/config.js';
import { createResolver } from '../src/discover.js';
import { loadJson } from '../src/rdf.js';

const SCHEMA = 'https://docs.basisregisters.staging-vlaanderen.be/schemas/feeds/wijzigingen/adres/2026-01-21/adres.json';
const baseDir = fileURLToPath(new URL('../contexts', import.meta.url));
const payloadDoc = loadJson(new URL('../contexts/wijzigingen-payload.jsonld', import.meta.url));

test('readConfig reads the shipped config', () => {
  const c = readConfig();
  assert.ok(c.baseDir.endsWith('/contexts'));
  assert.deepStrictEqual(c.envelope, []);
  assert.strictEqual(c.payload[SCHEMA], './wijzigingen-payload.jsonld');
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
  assert.deepStrictEqual(await loadContextValue('./wijzigingen-payload.jsonld', { baseDir }), { '@context': payloadDoc['@context'] });
  assert.deepStrictEqual(await loadContextValue({ a: 'https://x/a' }, { baseDir }), { '@context': { a: 'https://x/a' } });
  const arr = await loadContextValue(['./wijzigingen-payload.jsonld', { a: 'https://x/a' }], { baseDir });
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

test('an array-valued envelope entry applies the terms of every context in it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfg-'));
  writeFileSync(join(dir, 'a.jsonld'), JSON.stringify({ '@context': { alpha: 'https://example.test/alpha' } }));
  writeFileSync(join(dir, 'b.jsonld'), JSON.stringify({ '@context': { beta: 'https://example.test/beta' } }));
  const path = join(dir, 'config.json');
  writeFileSync(path, JSON.stringify({ envelope: [['./a.jsonld', './b.jsonld']], payload: {} }));
  const doc = await envelopeContextOf(readConfig(path));
  const { envelopeToQuads } = await import('../src/rdf.js');
  const event = { specversion: '1.0', id: '1', source: 'https://example.test/s', type: 't', alpha: 'x', beta: 'y' };
  const preds = (await envelopeToQuads(event, doc)).map((q) => q.predicate.value);
  assert.ok(preds.includes('https://example.test/alpha'));
  assert.ok(preds.includes('https://example.test/beta'));
});

test('a config entry whose file has an array @context yields a flat @context', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfg-'));
  writeFileSync(join(dir, 'inner.jsonld'), JSON.stringify({ '@context': [{ a: 'https://x/a' }, [{ b: 'https://x/b' }]] }));
  const doc = await loadContextValue(['./inner.jsonld', { c: 'https://x/c' }], { baseDir: dir });
  assert.deepStrictEqual(doc['@context'], [{ a: 'https://x/a' }, { b: 'https://x/b' }, { c: 'https://x/c' }]);
});
