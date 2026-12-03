import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { Parser } from 'n3';
import { openStore } from '../src/address-versions/store.js';
import { ADRES_SCHEMA } from '../src/simulate.js';
import { eventToRdf } from '../src/event-rdf.js';
import { readEvent } from '../src/address-versions/event-fields.js';
import { applyEvent } from '../src/address-versions/rules.js';
import { writeTurtle } from '../src/address-versions/export.js';
import { PREFIXES, STREAM_IRI } from '../src/address-versions/member.js';

const history = JSON.parse(
  readFileSync(new URL('../fixtures/staging-adres-200357-history.json', import.meta.url), 'utf8'),
);

const extra = {
  id: '99999999',
  time: '2024-01-01T00:00:00Z',
  type: 'basisregisters.address.update.v1',
  basisregisterseventtype: 'AddressWasCorrected',
  subject: 'https://data.vlaanderen.be/id/adres/200357',
  dataschema: ADRES_SCHEMA,
  data: { objectId: '200357', naamruimte: 'https://data.vlaanderen.be/id/adres', versieId: '2027-01-01T00:00:00+01:00', attributen: [{ naam: 'huisnummer', oudeWaarde: null, nieuweWaarde: '1' }] },
};

// Apply events to the store the way process.js does, without its validation.
async function apply(store, events, runId) {
  for (const json of events) {
    const read = readEvent(await eventToRdf(json));
    assert.equal(read.ok, true, read.detail);
    const objectId = read.fields.objectId;
    const result = applyEvent(store.getState(objectId), read.fields);
    if (result.state) store.putState(objectId, result.state, json.id);
    if (result.member) store.putMember(result.member, runId);
  }
}

async function setup() {
  const store = openStore();
  const run1 = store.startRun();
  await apply(store, history, run1);
  const run2 = store.startRun();
  await apply(store, [extra], run2);
  return { store, run1, run2 };
}

async function exported(store, selection) {
  const out = new PassThrough();
  let text = '';
  out.on('data', (c) => (text += c));
  await writeTurtle(store, selection, out);
  return new Parser().parse(text);
}

const members = (quads) => quads.filter((q) => q.predicate.value === PREFIXES.tree + 'member');

test('run export parses and has 31 members', async () => {
  const { store, run1 } = await setup();
  const quads = await exported(store, { runId: run1 });
  const m = members(quads);
  assert.strictEqual(m.length, 31);
  assert.ok(m.every((q) => q.subject.value === STREAM_IRI));
  const streams = quads.filter(
    (q) => q.predicate.value.endsWith('#type') && q.object.value === PREFIXES.ldes + 'EventStream',
  );
  assert.strictEqual(streams.length, 1);
});

test('run selection', async () => {
  const { store, run2 } = await setup();
  assert.strictEqual(members(await exported(store, { runId: run2 })).length, 1);
  assert.strictEqual(members(await exported(store, { all: true })).length, 32);
});

test('rejects instead of hanging when out is destroyed without an error', async () => {
  const { store } = await setup();
  const out = new PassThrough({ highWaterMark: 1 });
  out.once('data', () => out.destroy());
  await assert.rejects(writeTurtle(store, { all: true }, out));
});

test('rejects with the error of a failing out', async () => {
  const { store } = await setup();
  const boom = new Error('boom');
  const out = new PassThrough({ highWaterMark: 1 });
  out.once('data', () => out.destroy(boom));
  await assert.rejects(writeTurtle(store, { all: true }, out), (e) => e === boom);
});
