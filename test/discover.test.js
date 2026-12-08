import { test } from 'node:test';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';
import { loadJson, payloadToQuads } from '../src/rdf.js';
import {
  PAYLOAD_CONTEXT_REL, parseLinkHeader, anchoredContexts, schemaContext, createResolver,
} from '../src/discover.js';

const SCHEMA = 'https://docs.basisregisters.staging-vlaanderen.be/schemas/feeds/wijzigingen/adres/2026-01-21/adres.json';
const CTX_URL = 'https://implementatie.data.vlaanderen.be/hypothetical/wijzigingen-payload.jsonld';
const FEED = 'https://api.basisregisters.staging-vlaanderen.be/v3/feeds/wijzigingen/adressen?pagina=1';

const fixture = (f) => loadJson(new URL(`../fixtures/${f}`, import.meta.url));
const payloadDoc = loadJson(new URL('../contexts/wijzigingen-payload.jsonld', import.meta.url));
const schema = fixture('discovery/adres.schema.json');
const event = fixture('adres-events.json').find((e) => e.id === '5920028');

const annotated = (value) => ({ ...schema, 'x-jsonld-context': value });
const loadContext = async (url) => {
  if (url === CTX_URL) return payloadDoc;
  throw new Error(`unexpected context fetch ${url}`);
};
const noConfig = { baseDir: '.', envelope: [], payload: {} };
const noSchema = async () => { throw new Error('no schema server'); };
const envelopeLink = '<https://example.org/envelope.jsonld>; rel="http://www.w3.org/ns/json-ld#context"';
const anchorLink = `<${CTX_URL}>; rel="${PAYLOAD_CONTEXT_REL}"; anchor="${SCHEMA}"`;

// N-Quads of the payload, with blank-node labels normalised, to compare discovery routes.
const nq = async (res) => (await payloadToQuads(event, { resolved: res }))
  .quads.map((q) => `${q.subject.termType}${q.predicate.value}${q.object.termType === 'BlankNode' ? '_' : q.object.value}`).sort();
const reference = await nq(undefined);

test('parseLinkHeader splits links, rels and resolves anchor and target against the base', () => {
  const links = parseLinkHeader(`${envelopeLink}, <ctx.jsonld>; rel="a b"; anchor="schema.json"`, 'https://x.org/feed/p');
  assert.strictEqual(links.length, 2);
  assert.deepStrictEqual(links[0].rel, ['http://www.w3.org/ns/json-ld#context']);
  assert.strictEqual(links[0].anchor, null);
  assert.deepStrictEqual(links[1], { target: 'https://x.org/feed/ctx.jsonld', rel: ['a', 'b'], anchor: 'https://x.org/feed/schema.json' });
});

test('anchoredContexts keeps only payload-context links that carry an anchor', () => {
  const unanchored = `<${CTX_URL}>; rel="${PAYLOAD_CONTEXT_REL}"`;
  const map = anchoredContexts(`${envelopeLink}, ${unanchored}, ${anchorLink}`, FEED);
  assert.deepStrictEqual([...map], [[SCHEMA, CTX_URL]]);
});

test('schemaContext reads the root x-jsonld-context and ignores nested ones', () => {
  assert.strictEqual(schemaContext(schema), null);
  assert.strictEqual(schemaContext(annotated(CTX_URL)), CTX_URL);
  const nested = { ...schema, properties: { ...schema.properties, objectId: { 'x-jsonld-context': CTX_URL } } };
  assert.strictEqual(schemaContext(nested), null);
});

test('option A: inline x-jsonld-context in the schema gives the same RDF as the configured context', async () => {
  const resolve = createResolver({ config: noConfig, discover: ['x-jsonld-context'], loadSchema: async () => annotated(payloadDoc['@context']), loadContext });
  const res = await resolve(SCHEMA);
  assert.strictEqual(res.via, 'x-jsonld-context');
  assert.deepStrictEqual(await nq(res), reference);
});

test('option A: x-jsonld-context as a URL is loaded through loadContext', async () => {
  const resolve = createResolver({ config: noConfig, discover: ['x-jsonld-context'], loadSchema: async () => annotated(CTX_URL), loadContext });
  const res = await resolve(SCHEMA);
  assert.strictEqual(res.via, 'x-jsonld-context');
  assert.strictEqual(res.source, CTX_URL);
  assert.deepStrictEqual(await nq(res), reference);
});

test('option B: an anchored Link header on the feed gives the same RDF as the configured context', async () => {
  const resolve = createResolver({ config: noConfig, discover: ['anchor'], linkHeader: `${envelopeLink}, ${anchorLink}`, base: FEED, loadSchema: noSchema, loadContext });
  const res = await resolve(SCHEMA);
  assert.strictEqual(res.via, 'link-anchor');
  assert.strictEqual(res.source, CTX_URL);
  assert.deepStrictEqual(await nq(res), reference);
});

test('the schema annotation wins over the anchored header', async () => {
  const resolve = createResolver({
    config: noConfig, discover: ['x-jsonld-context', 'anchor'],
    linkHeader: anchorLink, base: FEED, loadSchema: async () => annotated(payloadDoc['@context']), loadContext,
  });
  assert.strictEqual((await resolve(SCHEMA)).via, 'x-jsonld-context');
});

test('an anchor for another schema does not apply', async () => {
  const other = `<${CTX_URL}>; rel="${PAYLOAD_CONTEXT_REL}"; anchor="${SCHEMA.replace('adres.json', 'andere.json')}"`;
  const resolve = createResolver({ config: noConfig, discover: ['anchor'], linkHeader: other, base: FEED, loadSchema: noSchema, loadContext });
  const res = await resolve(SCHEMA);
  assert.strictEqual(res.context, null);
  assert.strictEqual(res.via, null);
});

test('a failing discovery route is reported and the configured context is not touched', async () => {
  const resolve = createResolver({ config: noConfig, discover: ['x-jsonld-context'], loadSchema: noSchema, loadContext });
  const res = await resolve(SCHEMA);
  assert.strictEqual(res.via, null);
  assert.match(res.warnings.join(' '), /no schema server/);
});

test('the shipped config resolves the adres schema as config', async () => {
  const res = await createResolver()(SCHEMA);
  assert.strictEqual(res.via, 'config');
  assert.strictEqual(res.source, './wijzigingen-payload.jsonld');
  assert.deepStrictEqual(await nq(res), reference);
});

test('without discover no schema is fetched', async () => {
  const loadSchema = async () => { throw new Error('must not be called'); };
  const res = await createResolver({ config: noConfig, loadSchema, linkHeader: anchorLink, base: FEED })(SCHEMA);
  assert.strictEqual(res.via, null);
  assert.deepStrictEqual(res.warnings, []);
});

test('config wins over discovery', async () => {
  const config = { baseDir: fileURLToPath(new URL('../contexts', import.meta.url)), envelope: [], payload: { [SCHEMA]: './wijzigingen-payload.jsonld' } };
  const resolve = createResolver({ config, discover: ['x-jsonld-context'], loadSchema: async () => annotated(CTX_URL), loadContext });
  assert.strictEqual((await resolve(SCHEMA)).via, 'config');
});

test('a context URL that fails to load falls through to the next route', async () => {
  const resolve = createResolver({
    config: noConfig, discover: ['x-jsonld-context'], loadSchema: async () => annotated('https://evil.example/ctx.jsonld'), loadContext,
  });
  const res = await resolve(SCHEMA);
  assert.strictEqual(res.via, null);
  assert.match(res.warnings.join(' '), /evil\.example/);
});

test('resolution is cached per dataschema', async () => {
  let calls = 0;
  const resolve = createResolver({ config: noConfig, discover: ['x-jsonld-context'], loadSchema: async () => { calls += 1; return annotated(CTX_URL); }, loadContext });
  await resolve(SCHEMA);
  await resolve(SCHEMA);
  assert.strictEqual(calls, 1);
});

for (const value of ['./wijzigingen-payload.jsonld', '/etc/passwd']) {
  test(`a schema's x-jsonld-context "${value}" is never read as a local path`, async () => {
    const loadSchema = async () => annotated(value);
    // Default loadContext (allow-listed fetch): a scheme-less string is refused, nothing is read.
    const res = await createResolver({ config: noConfig, discover: ['x-jsonld-context'], loadSchema })(SCHEMA);
    assert.strictEqual(res.via, null);
    assert.strictEqual(res.context, null);
    assert.match(res.warnings.join(' '), /x-jsonld-context of .*adres\.json/);
    // The string reaches loadContext, the only thing that may interpret it.
    const seen = [];
    const spy = async (u) => { seen.push(u); throw new Error('spy refuses'); };
    const res2 = await createResolver({ config: noConfig, discover: ['x-jsonld-context'], loadSchema, loadContext: spy })(SCHEMA);
    assert.deepStrictEqual(seen, [value]);
    assert.strictEqual(res2.context, null);
    assert.match(res2.warnings.join(' '), /spy refuses/);
  });
}
