import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Parser } from 'n3';
import { membersOf, compareMembers, shapeProblems, fetchView, INTENDED } from '../ldio/compare.js';

const V = 'https://example.org/thing/1/v1';
const parse = (nt) => new Parser({ format: 'N-Triples' }).parse(nt);
const member = (nt) => membersOf(parse(nt), [V]);

const BASE = `<${V}> <http://www.w3.org/ns/prov#generatedAtTime> "2026-01-01T00:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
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
