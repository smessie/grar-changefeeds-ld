import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FIXTURES, runFixture } from './golden/capture.js';

// Per-fixture overrides of the golden summary (key by key), for intended behaviour changes.
const EXPECTED = {
  // Intended difference 1: edge-1 keeps invalid-id (non-numeric id); edge-2 now stops at the missing payload context.
  'adres-edge': { reports: { 'invalid-id': 1, 'no-payload-context': 1 } },
};

const golden = (name) => new URL(`./golden/${name}`, import.meta.url);

for (const fixture of FIXTURES) {
  test(`golden output of ${fixture}`, () => {
    const { lines, summary } = runFixture(fixture);
    const expectedLines = readFileSync(golden(`${fixture}.nt`), 'utf8').split('\n').filter(Boolean);
    const expectedSummary = {
      ...JSON.parse(readFileSync(golden(`${fixture}.reports.json`), 'utf8')),
      ...EXPECTED[fixture],
    };
    assert.deepEqual(summary, expectedSummary);
    assert.deepEqual(lines, expectedLines);
  });
}
