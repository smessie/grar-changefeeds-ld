import { readFileSync } from 'node:fs';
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
