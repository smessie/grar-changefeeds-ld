// Simulates GRAR adopting one of the two discovery options, so both can be demonstrated offline.
// Nothing here exists at GRAR today; the context URL below is hypothetical.
import { fileURLToPath } from 'node:url';
import { loadJson } from './rdf.js';
import { PAYLOAD_CONTEXT_REL, createResolver } from './discover.js';

export const ADRES_SCHEMA =
  'https://docs.basisregisters.staging-vlaanderen.be/schemas/feeds/wijzigingen/adres/2026-01-21/adres.json';
export const HYPOTHETICAL_CONTEXT_URL = 'https://implementatie.data.vlaanderen.be/hypothetical/wijzigingen-payload.jsonld';

// No configured payload contexts: the result shows that discovery alone is enough.
const noConfig = { baseDir: fileURLToPath(new URL('../contexts/', import.meta.url)), envelope: [], payload: {} };

const schema = loadJson(new URL('../fixtures/discovery/adres.schema.json', import.meta.url));
const payloadDoc = loadJson(new URL('../contexts/wijzigingen-payload.jsonld', import.meta.url));

// Option A: GRAR's own schema (a real copy) plus one root-level key with the context inline.
export const annotatedSchema = { ...schema, 'x-jsonld-context': payloadDoc['@context'] };

// Option B: the extra header GRAR would send on the feed, next to the envelope-context header.
export const anchoredLinkHeader = `<${HYPOTHETICAL_CONTEXT_URL}>; rel="${PAYLOAD_CONTEXT_REL}"; anchor="${ADRES_SCHEMA}"`;

const fromMap = (map, what) => async (url) => {
  if (Object.hasOwn(map, url)) return map[url];
  throw new Error(`simulated ${what} not available: ${url}`);
};

export const SIMULATIONS = ['x-jsonld-context', 'anchor'];

// A resolver as if GRAR had adopted `mode`. The configured payload mapping is ignored.
export function simulatedResolver(mode) {
  if (mode === 'x-jsonld-context') {
    return createResolver({
      config: noConfig, discover: [mode], loadSchema: fromMap({ [ADRES_SCHEMA]: annotatedSchema }, 'schema'),
    });
  }
  if (mode === 'anchor') {
    return createResolver({
      config: noConfig,
      discover: [mode],
      linkHeader: anchoredLinkHeader,
      base: 'https://api.basisregisters.staging-vlaanderen.be/v3/feeds/wijzigingen/adressen',
      loadSchema: fromMap({ [ADRES_SCHEMA]: schema }, 'schema'),
      loadContext: fromMap({ [HYPOTHETICAL_CONTEXT_URL]: payloadDoc }, 'context'),
    });
  }
  throw new Error(`unknown simulation "${mode}"; use one of: ${SIMULATIONS.join(', ')}`);
}
