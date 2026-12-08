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

const EVENTTYPE = '<https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#basisregisterseventtype>';

const expectedOf = (fixture) => ({
  lines: readFileSync(golden(`${fixture}.nt`), 'utf8').split('\n').filter(Boolean),
  summary: { ...JSON.parse(readFileSync(golden(`${fixture}.reports.json`), 'utf8')), ...EXPECTED[fixture] },
});

for (const { name: fixture, args } of FIXTURES) {
  if (args) {
    test(`golden output of ${fixture}`, () => {
      const { lines, summary } = runFixture(fixture, args);
      const expected = expectedOf(fixture);
      assert.deepEqual(summary, expected.summary);
      assert.deepEqual(lines, expected.lines);
    });
    continue;
  }

  test(`golden output of ${fixture} with the extensions config`, () => {
    const { lines, summary } = runFixture(fixture, ['--contexts', 'contexts/config-with-extensions.json']);
    const expected = expectedOf(fixture);
    assert.deepEqual(summary, expected.summary);
    assert.deepEqual(lines, expected.lines);
  });

  test(`golden output of ${fixture} with the default config`, () => {
    const { lines, summary } = runFixture(fixture);
    const expected = expectedOf(fixture);
    assert.deepEqual(summary, expected.summary);
    assert.deepEqual(lines, expected.lines.filter((l) => !l.includes(EVENTTYPE)));
  });
}
