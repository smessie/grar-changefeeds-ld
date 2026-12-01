import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import jsonld from 'jsonld';
import { Parser } from 'n3';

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

// dataschema IRI -> payload context file (resolved relative to this module).
export const PAYLOAD_CONTEXTS = {
  'https://docs.basisregisters.staging-vlaanderen.be/schemas/feeds/wijzigingen/adres/2026-01-21/adres.json':
    fileURLToPath(new URL('../contexts/adres-payload.jsonld', import.meta.url)),
};

const ctxCache = new Map();

// Collects plain key names (at any depth) that have no term in the context.
// JSON-LD keywords never count; a key with a null value is a known term, not dropped.
function droppedKeys(value, terms, out = new Set()) {
  if (Array.isArray(value)) value.forEach((v) => droppedKeys(v, terms, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (!k.startsWith('@') && !terms.has(k)) out.add(k);
      droppedKeys(v, terms, out);
    }
  }
  return out;
}

// Applies the payload context chosen by event.dataschema to event.data.
// Returns { quads, context, dropped }; context is null for an unknown dataschema.
export async function payloadToQuads(event, opts = {}) {
  if (!Object.hasOwn(PAYLOAD_CONTEXTS, event.dataschema)) return { quads: [], context: null, dropped: [] };
  const path = PAYLOAD_CONTEXTS[event.dataschema];
  if (!ctxCache.has(path)) ctxCache.set(path, loadJson(path));
  const ctx = ctxCache.get(path);
  const nquads = await toNQuads(event.data, ctx);
  const quads = new Parser({ format: 'N-Quads', blankNodePrefix: opts.blankNodePrefix ?? '' }).parse(nquads);
  const terms = new Set(Object.keys(ctx['@context']));
  return { quads, context: path, dropped: [...droppedKeys(event.data, terms)] };
}
