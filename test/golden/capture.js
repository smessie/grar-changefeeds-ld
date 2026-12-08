// Captures the current output of feed B as golden files.
// Usage: node test/golden/capture.js
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Parser, Writer } from 'n3';

export const FIXTURES = [
  'staging-adres-200357-history',
  'adres-events',
  'adres-edge',
  'staging-adressen-pagina-59190',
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
  for (const fixture of FIXTURES) {
    const { lines, summary } = runFixture(fixture, ['--contexts', 'contexts/config-with-extensions.json']);
    writeFileSync(join(root, 'test/golden', `${fixture}.nt`), lines.join('\n') + (lines.length ? '\n' : ''));
    writeFileSync(join(root, 'test/golden', `${fixture}.reports.json`), JSON.stringify(summary, null, 2) + '\n');
    console.log(fixture, lines.length, JSON.stringify(summary));
  }
}
