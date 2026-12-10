// Captures the current output of feed B as golden files.
// Usage: node test/golden/capture.js [fixture-name]  (without a name: all fixtures)
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Parser, Writer } from 'n3';

const WITH_EXTENSIONS = ['--contexts', 'contexts/config-with-extensions.json'];

// `args` is the single run of a fixture; without it the fixture runs twice (extensions config and default config) in the golden test.
export const FIXTURES = [
  { name: 'staging-adres-200357-history' },
  { name: 'adres-events' },
  { name: 'adres-edge' },
  { name: 'staging-adressen-pagina-59190' },
  { name: 'adres-tombstone' },
  { name: 'adres-corrections', args: ['--contexts', 'test/fixtures/config-corrections.json'] },
];

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// Runs feed B over one fixture with --all (extraArgs are appended to the CLI arguments); returns sorted N-Triples lines and the summary subset.
export function runFixture(fixture, extraArgs = []) {
  const dir = mkdtempSync(join(tmpdir(), 'av-golden-'));
  const res = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      'src/address-versions.js',
      '--file', `fixtures/${fixture}.json`,
      '--all',
      '--db', join(dir, 'b.sqlite'),
      '--out', dir,
      ...extraArgs,
    ],
    { cwd: root, encoding: 'utf8', env: { ...process.env, GRAR_API_KEY: '' } },
  );
  if (res.status !== 0) throw new Error(`${fixture}: exit ${res.status}\n${res.stderr}`);
  const { members, applied, skipped, reports } = JSON.parse(res.stdout);
  const quads = new Parser({ blankNodePrefix: '' }).parse(
    readFileSync(join(dir, 'address-versions-all.ttl'), 'utf8'),
  );
  const nt = new Writer({ format: 'N-Triples' }).quadsToString(quads);
  const lines = [...new Set(nt.split('\n').filter(Boolean))].sort();
  return { lines, summary: { members, applied, skipped, reports } };
}

// `node --test` also picks this file up; it must not rewrite the golden files then.
if (process.argv[1] === fileURLToPath(import.meta.url) && !process.env.NODE_TEST_CONTEXT) {
  const only = process.argv[2];
  for (const { name: fixture, args = WITH_EXTENSIONS } of FIXTURES.filter((f) => !only || f.name === only)) {
    const { lines, summary } = runFixture(fixture, args);
    writeFileSync(join(root, 'test/golden', `${fixture}.nt`), lines.join('\n') + (lines.length ? '\n' : ''));
    writeFileSync(join(root, 'test/golden', `${fixture}.reports.json`), JSON.stringify(summary, null, 2) + '\n');
    console.log(fixture, lines.length, JSON.stringify(summary));
  }
}
