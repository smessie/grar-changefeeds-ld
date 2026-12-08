import { readFileSync } from 'node:fs';
import jsonld from 'jsonld';
import { Parser } from 'n3';
import { readConfig, loadContextValue } from './config.js';

export function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

// Events are untrusted input: never let a "@context" URL inside them trigger a fetch.
class RemoteLoadRefused extends Error {}
async function refuseRemote(url) {
  throw new RemoteLoadRefused(`Remote document loading is disabled; refusing to fetch ${url}`);
}

// jsonld wraps loader errors; surface our own clear message instead.
async function toNQuads(doc, expandContext) {
  try {
    return await jsonld.toRDF(doc, { expandContext, format: 'application/n-quads', documentLoader: refuseRemote });
  } catch (e) {
    throw e?.details?.cause instanceof RemoteLoadRefused ? e.details.cause : e;
  }
}

// Applies the envelope context to a CloudEvent and returns RDF/JS quads.
// Accepts either a bare context object or a document with an "@context" key.
// opts.blankNodePrefix keeps blank-node labels unique when quads are merged.
export async function envelopeToQuads(event, envelopeCtx, opts = {}) {
  const nquads = await toNQuads(event, envelopeCtx);
  return new Parser({ format: 'N-Quads', blankNodePrefix: opts.blankNodePrefix ?? '' }).parse(nquads);
}

// Default payload contexts, from the shipped config, loaded once per dataschema.
let defaultConfig;
const ctxCache = new Map();
async function defaultContext(dataschema) {
  defaultConfig ??= readConfig();
  if (!Object.hasOwn(defaultConfig.payload, dataschema)) return {};
  if (!ctxCache.has(dataschema)) {
    const value = defaultConfig.payload[dataschema];
    ctxCache.set(dataschema, loadContextValue(value, { baseDir: defaultConfig.baseDir })
      .then((context) => ({ context, source: typeof value === 'string' ? value : 'inline' })));
  }
  return ctxCache.get(dataschema);
}

// A key is known when it is a context term or a compact IRI whose prefix is a context term.
const knownKey = (k, terms) => terms.has(k) || (k.includes(':') && terms.has(k.split(':')[0]));
const ABSOLUTE_IRI = /^[A-Za-z][A-Za-z0-9+.-]*:/;

// Only http(s) IRIs without characters that could break out of an IRI in Turtle or N-Triples are written.
// Shared with feed B (rules.js). jsonld also drops silently any IRI with whitespace, so a value that fails
// this test is reported as "<naam>:invalid-iri".
export const SAFE_IRI = /^https?:\/\/[^<>"{}|^`\\\x00-\x20]+$/;

// Also reports "<naam>:invalid-iri" when a non-null string value (or list item) of a key that the
// type's scoped context coerces with "@type": "@id" does not pass SAFE_IRI.
// Collects key names (at any depth) that have no term in the context, and unmapped type values
// (neither a term nor an absolute IRI) as "<key>:<value>", for "@type" and its aliases (e.g. "naam:onbekend").
// Other JSON-LD keywords never count; a key with a null value is a known term, not dropped.
function droppedKeys(value, info, out = new Set()) {
  const { terms, typeKeys, idKeys } = info;
  if (Array.isArray(value)) value.forEach((v) => droppedKeys(v, info, out));
  else if (value && typeof value === 'object') {
    for (const k of typeKeys) {
      for (const t of [value[k]].flat()) {
        for (const idKey of (typeof t === 'string' && idKeys.get(t)) || []) {
          const bad = [value[idKey]].flat().some((x) => typeof x === 'string' && !SAFE_IRI.test(x));
          if (bad) out.add(`${t}:invalid-iri`);
        }
      }
    }
    for (const [k, v] of Object.entries(value)) {
      if (typeKeys.has(k)) {
        for (const t of [v].flat()) if (typeof t === 'string' && !terms.has(t) && !ABSOLUTE_IRI.test(t)) out.add(`${k}:${t}`);
      } else if (!k.startsWith('@') && !knownKey(k, terms)) out.add(k);
      droppedKeys(v, info, out);
    }
  }
  return out;
}

// Top-level event keys (other than "data", which has its own context) with no envelope term.
export function envelopeDropped(event, envelopeCtx) {
  const terms = new Set([envelopeCtx['@context'] ?? envelopeCtx].flat().flatMap((c) => (c && typeof c === 'object' ? Object.keys(c) : [])));
  return Object.keys(event).filter((k) => k !== 'data' && !k.startsWith('@') && !knownKey(k, terms));
}

// Term names of a context document, including those of scoped contexts, and the keys that alias "@type".
// idKeys maps a term to the keys its scoped context coerces with "@type": "@id".
// The context ("@context") may be an object or an array of objects.
function contextInfo(doc) {
  const terms = new Set();
  const idKeys = new Map();
  const typeKeys = new Set(['@type']);
  const walk = (ctx) => {
    for (const c of [ctx].flat()) {
      if (!c || typeof c !== 'object') continue;
      for (const [k, v] of Object.entries(c)) {
        if (k.startsWith('@')) continue;
        terms.add(k);
        if (v === '@type' || v?.['@id'] === '@type') typeKeys.add(k);
        if (v && typeof v === 'object' && v['@context']) {
          const ids = [v['@context']].flat().flatMap((sc) => Object.entries(sc ?? {}).filter(([, d]) => d?.['@type'] === '@id').map(([key]) => key));
          if (ids.length) idKeys.set(k, [...new Set([...(idKeys.get(k) ?? []), ...ids])]);
          walk(v['@context']);
        }
      }
    }
  };
  walk(doc['@context']);
  for (const k of typeKeys) terms.delete(k);
  return { terms, typeKeys, idKeys };
}

// GRAR's schema allows no "@context" inside data. Below the root it could redefine the
// unprotected attribute terms, so it is refused.
function assertNoNestedContext(value, path = 'data') {
  if (Array.isArray(value)) value.forEach((v, i) => assertNoNestedContext(v, `${path}[${i}]`));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === '@context' && path !== 'data') throw new Error(`refusing an embedded @context at ${path}`);
      assertNoNestedContext(v, `${path}.${k}`);
    }
  }
}

// Applies a payload context to event.data. Returns { quads, context, dropped }.
// Without opts.resolved the context is chosen by event.dataschema from the shipped config (contexts/config.json).
// opts.resolved ({ context, source } from discover.js) supplies the context instead;
// context is null (no quads) when no context was found.
export async function payloadToQuads(event, opts = {}) {
  let ctx;
  let source;
  if (opts.resolved !== undefined) {
    ({ context: ctx, source } = opts.resolved ?? {});
  } else {
    ({ context: ctx, source } = await defaultContext(event.dataschema));
  }
  if (!ctx) return { quads: [], context: null, dropped: [] };
  assertNoNestedContext(event.data);
  const nquads = await toNQuads(event.data, ctx);
  const quads = new Parser({ format: 'N-Quads', blankNodePrefix: opts.blankNodePrefix ?? '' }).parse(nquads);
  return { quads, context: source, dropped: [...droppedKeys(event.data, contextInfo(ctx))] };
}
