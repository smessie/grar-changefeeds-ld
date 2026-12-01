import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import jsonld from 'jsonld';
import { Parser } from 'n3';

export function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

// Applies the envelope context to a CloudEvent and returns RDF/JS quads.
// Accepts either a bare context object or a document with an "@context" key.
export async function envelopeToQuads(event, envelopeCtx) {
  const nquads = await jsonld.toRDF(event, {
    expandContext: envelopeCtx,
    format: 'application/n-quads',
  });
  return new Parser({ format: 'N-Quads' }).parse(nquads);
}

// dataschema IRI -> payload context file (resolved relative to this module).
export const PAYLOAD_CONTEXTS = {
  'https://docs.basisregisters.staging-vlaanderen.be/schemas/feeds/wijzigingen/adres/2026-01-21/adres.json':
    fileURLToPath(new URL('../contexts/adres-payload.jsonld', import.meta.url)),
};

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
export async function payloadToQuads(event) {
  const path = PAYLOAD_CONTEXTS[event.dataschema];
  if (!path) return { quads: [], context: null, dropped: [] };
  const ctx = loadJson(path);
  const nquads = await jsonld.toRDF(event.data, {
    expandContext: ctx,
    format: 'application/n-quads',
  });
  const quads = new Parser({ format: 'N-Quads' }).parse(nquads);
  const terms = new Set(Object.keys(ctx['@context']));
  return { quads, context: path, dropped: [...droppedKeys(event.data, terms)] };
}
