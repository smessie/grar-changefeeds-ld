import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Parser, Writer } from 'n3';

const run = (args) =>
  spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', 'src/address-versions.js', ...args],
    { encoding: 'utf8', env: { ...process.env, GRAR_API_KEY: '' } },
  );

const input = 'fixtures/staging-adres-200357-history.json';

test('file input writes members and a summary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'av-cli-'));
  const res = run(['--file', input, '--db', join(dir, 'b.sqlite'), '--out', dir]);
  assert.equal(res.status, 0, res.stderr);
  const summary = JSON.parse(res.stdout);
  assert.equal(summary.members, 31);
  assert.deepEqual(summary.reports, {});
  const ttl = readdirSync(dir).filter((f) => f.endsWith('.ttl'));
  assert.equal(ttl.length, 1);
  assert.ok(new Parser().parse(readFileSync(join(dir, ttl[0]), 'utf8')).length > 0);
});

test('second run resumes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'av-cli-'));
  const args = ['--file', input, '--db', join(dir, 'b.sqlite'), '--out', dir];
  assert.equal(run(args).status, 0);
  const summary = JSON.parse(run(args).stdout);
  assert.equal(summary.alreadyProcessed, 31);
  assert.equal(summary.members, 0);
});

test('no input shows usage', () => {
  const res = run([]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Usage/);
});

test('a failed --verify fetch is written as an error and exits 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'av-cli-'));
  const res = run(['--file', input, '--db', join(dir, 'b.sqlite'), '--out', dir, '--verify', '200357']);
  assert.equal(res.status, 1);
  const summary = JSON.parse(res.stdout);
  assert.match(summary.verify['200357'].error, /GRAR_API_KEY/);
});

test('several inputs are read in one ordered pass', () => {
  const dir = mkdtempSync(join(tmpdir(), 'av-cli-'));
  const events = JSON.parse(readFileSync(input, 'utf8'));
  const late = join(dir, 'late.json');
  const early = join(dir, 'early.json');
  writeFileSync(late, JSON.stringify(events.slice(10)));
  writeFileSync(early, JSON.stringify(events.slice(0, 10)));
  const res = run(['--file', late, early, '--db', join(dir, 'b.sqlite'), '--out', dir]);
  assert.equal(res.status, 0, res.stderr);
  const summary = JSON.parse(res.stdout);
  assert.equal(summary.members, 31);
  assert.deepEqual(summary.reports, {});
});

test('--simulate x-jsonld-context finds the known schema and reports the unknown one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'av-cli-'));
  const res = run([
    '--file', 'fixtures/adres-edge.json', '--simulate', 'x-jsonld-context',
    '--db', join(dir, 'b.sqlite'), '--out', dir,
  ]);
  assert.equal(res.status, 0, res.stderr);
  const summary = JSON.parse(res.stdout);
  assert.deepEqual(summary.reports, { 'invalid-id': 1, 'no-payload-context': 1 });
  assert.deepEqual(summary.discovery, { 'x-jsonld-context': 1, none: 1 });
});

test('--simulate x-jsonld-context writes the same N-Triples as the local table', () => {
  const nt = (extra) => {
    const dir = mkdtempSync(join(tmpdir(), 'av-cli-'));
    const res = run(['--file', input, '--all', '--db', join(dir, 'b.sqlite'), '--out', dir, ...extra]);
    assert.equal(res.status, 0, res.stderr);
    const quads = new Parser({ blankNodePrefix: '' }).parse(
      readFileSync(join(dir, 'address-versions-all.ttl'), 'utf8'),
    );
    return new Writer({ format: 'N-Triples' }).quadsToString(quads).split('\n').filter(Boolean).sort();
  };
  const local = nt([]);
  assert.ok(local.length > 0);
  assert.deepEqual(nt(['--simulate', 'x-jsonld-context']), local);
});

test('an unknown --simulate mode shows usage', () => {
  const res = run(['--file', input, '--simulate', 'foo']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Usage/);
});

test('the usage lists --repair', () => {
  assert.match(run([]).stderr, /--repair/);
});

test('bad --contexts file exits 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'av-cli-'));
  const config = join(dir, 'bad.json');
  writeFileSync(config, '{}');
  const res = run(['--file', input, '--contexts', config, '--db', join(dir, 'b.sqlite'), '--out', dir]);
  assert.equal(res.status, 1);
  assert.ok(res.stderr.includes(config), res.stderr);
  assert.deepEqual(readdirSync(dir), ['bad.json']);
});

test('unknown --discover value shows usage', () => {
  const res = run(['--file', input, '--discover', 'bogus']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Usage/);
});

test('--contexts accepts the shipped extensions config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'av-cli-'));
  const res = run(['--file', input, '--contexts', 'contexts/config-with-extensions.json', '--db', join(dir, 'b.sqlite'), '--out', dir]);
  assert.equal(res.status, 0, res.stderr);
});
