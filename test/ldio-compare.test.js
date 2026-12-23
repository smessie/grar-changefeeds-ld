import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Parser } from 'n3';
import { membersOf, compareMembers, shapeProblems, fetchView, toPipelineShape, INTENDED } from '../ldio/compare.js';

const V = 'https://example.org/thing/1/v1';
const parse = (nt) => new Parser({ format: 'N-Triples' }).parse(nt);
const member = (nt) => membersOf(parse(nt), [V]);

const BASE = `<${V}> <http://purl.org/dc/terms/created> "2026-01-01T00:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
<${V}> <https://example.org/p> _:a .
_:a <https://example.org/q> _:b .
_:a <https://example.org/q> _:c .
_:b <https://example.org/r> "1" .
_:c <https://example.org/r> "2" .
`;

test('members equal up to blank node labels', async () => {
  const relabelled = BASE.replaceAll('_:a', '_:x').replaceAll('_:b', '_:y').replaceAll('_:c', '_:z');
  const { unexpected } = await compareMembers(member(BASE), member(relabelled));
  assert.deepEqual(unexpected, []);
});

test('a different value is reported per member', async () => {
  const { unexpected } = await compareMembers(member(BASE), member(BASE.replace('"2"', '"3"')));
  assert.equal(unexpected.length, 1);
  assert.equal(unexpected[0].member, V);
  assert.ok(unexpected[0].onlyGolden.some((l) => l.includes('"2"')));
  assert.ok(unexpected[0].onlyActual.some((l) => l.includes('"3"')));
});

test('two position nodes instead of one is a difference', async () => {
  const split = BASE.replace('_:a <https://example.org/q> _:c .', `<${V}> <https://example.org/p> _:d .\n_:d <https://example.org/q> _:c .`);
  const { unexpected } = await compareMembers(member(BASE), member(split));
  assert.equal(unexpected.length, 1);
});

test('intended predicates are left out and listed; missing members are unexpected', async () => {
  const golden = member(BASE + `<${V}> <${INTENDED[0].predicate}> "X" .\n`);
  const { unexpected, intended } = await compareMembers(golden, member(BASE));
  assert.deepEqual(unexpected, []);
  assert.equal(intended.length, 1);
  const missing = await compareMembers(golden, new Map());
  assert.equal(missing.unexpected[0].problem, 'missing in the LDES Server');
});

test('shape: one IRI subject, blank nodes referenced once, typed timestamp', () => {
  assert.deepEqual(shapeProblems(parse(BASE)), []);
  const shared = parse(BASE + `<${V}> <https://example.org/s> _:b .\n`);
  assert.match(shapeProblems(shared).join(), /_?b.* referenced 2 times/);
  const untyped = parse(BASE.replace('^^<http://www.w3.org/2001/XMLSchema#dateTime>', ''));
  assert.match(shapeProblems(untyped).join(), /xsd:dateTime/);
});

test('fetchView follows tree:node relations and collects members', async () => {
  const pages = {
    'http://s/es/v': '<http://s/es/v> <https://w3id.org/tree#relation> [ <https://w3id.org/tree#node> <v?pageNumber=1> ] .',
    'http://s/es/v?pageNumber=1': `<http://s/es> <https://w3id.org/tree#member> <${V}> .\n<${V}> <https://example.org/p> "x" .`,
  };
  const fake = async (url) => ({ ok: url in pages, status: 200, text: async () => pages[url] });
  const { memberIris, pages: n } = await fetchView('http://s/es/v', fake);
  assert.deepEqual(memberIris, [V]);
  assert.equal(n, 2);
});

test('toPipelineShape rewrites a golden member to the member shape of the pipeline', async () => {
  const G = 'https://data.vlaanderen.be/ns/generiek#';
  const T = '<http://www.w3.org/1999/02/22-rdf-syntax-ns#type>';
  const time = '"2026-01-01T00:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime>';
  const golden = member(`<${V}> <http://www.w3.org/ns/prov#generatedAtTime> ${time} .
<${V}> <https://w3id.org/cloudevents#id> "7" .
<${V}> <${G}naamruimte> "https://example.org/thing" .
<${V}> <${G}lokaleIdentificator> "1" .
<${V}> <${G}versieIdentificator> "v1" .
<${V}> <https://data.vlaanderen.be/ns/adres#Adresvoorstelling.busnummer> "2" .
<${V}> <https://example.org/p> _:a .
_:a <https://www.w3.org/ns/locn#geometry> "g" .
`);
  const M = `${V}/7`;
  const expected = membersOf(parse(`<${M}> <http://purl.org/dc/terms/created> ${time} .
<${M}> <https://w3id.org/cloudevents#id> "7" .
<${M}> <http://www.w3.org/ns/adms#identifier> _:i .
_:i ${T} <http://www.w3.org/ns/adms#Identifier> .
_:i <${G}gestructureerdeIdentificator> _:s .
_:s ${T} <${G}GestructureerdeIdentificator> .
_:s <${G}naamruimte> "https://example.org/thing" .
_:s <${G}lokaleIdentificator> "1" .
_:s <${G}versieIdentificator> "v1" .
<${M}> <https://data.vlaanderen.be/ns/adres#busnummer> "2" .
<${M}> <https://example.org/p> _:a .
_:a <http://www.w3.org/ns/locn#geometry> "g" .
`), [M]);
  const { unexpected } = await compareMembers(toPipelineShape(golden), expected);
  assert.deepEqual(unexpected, []);
  assert.throws(() => toPipelineShape(member(BASE)), /no ce:id/);
});

test('toPipelineShape links a correction to the corrected member, with its event id', () => {
  const ID = '<https://w3id.org/cloudevents#id>';
  const REVISION = 'http://www.w3.org/ns/prov#wasRevisionOf';
  const W = 'https://example.org/thing/1/v2';
  const golden = membersOf(parse(`<${V}> ${ID} "7" .\n<${W}> ${ID} "8" .\n<${W}> <${REVISION}> <${V}> .\n`), [V, W]);
  const link = toPipelineShape(golden).get(`${W}/8`).find((q) => q.predicate.value === REVISION);
  assert.equal(link.object.value, `${V}/7`);
  golden.delete(V);
  assert.throws(() => toPipelineShape(golden), /is missing or has no ce:id/);
});
