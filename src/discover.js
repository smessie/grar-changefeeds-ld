// Discovering the payload context for an event's dataschema, without knowing it in advance.
// Two candidate conventions, tried in this order (see README / findings):
//   A. "x-jsonld-context" at the root of the JSON Schema that dataschema points to
//      (draft-polli-restapi-ld-keywords, also used by OGC Building Blocks and OpenAPI).
//   B. A Link header on the feed response with an "anchor" naming the schema (RFC 8288 §3.2)
//      and an extension relation type for "payload context of data following this schema".
// Discovery is opt-in; the configured payload contexts (src/config.js) come first.
// A is the chosen option (sync of 3 Dec 2026); B is kept as the documented alternative.
import { readConfig, loadContextValue, materialize } from './config.js';

// Placeholder: no registered link relation means this (IANA checked Dec 2026); the IRI is to be decided.
export const PAYLOAD_CONTEXT_REL = 'https://example.org/TBD#payloadContext';

export const SCHEMA_HOSTS = ['docs.basisregisters.staging-vlaanderen.be', 'docs.basisregisters.vlaanderen.be'];
export const CONTEXT_HOSTS = ['implementatie.data.vlaanderen.be', 'implementatie.data.test-vlaanderen.be'];

const LINK = /<([^>]*)>\s*((?:;\s*[\w*-]+\s*(?:=\s*(?:"[^"]*"|[^;,\s]*))?\s*)*)/g;
const PARAM = /;\s*([\w*-]+)\s*(?:=\s*(?:"([^"]*)"|([^;,\s]*)))?/g;

const absolute = (ref, base) => {
  try { return new URL(ref, base).href; } catch { return null; }
};

// Parses an HTTP Link header into { target, rel: string[], anchor|null }, resolving URIs against base.
export function parseLinkHeader(header, base) {
  const links = [];
  for (const [, target, params] of String(header ?? '').matchAll(LINK)) {
    const p = {};
    for (const [, name, quoted, bare] of params.matchAll(PARAM)) {
      const key = name.toLowerCase();
      if (!(key in p)) p[key] = quoted ?? bare ?? '';
    }
    links.push({
      target: absolute(target, base),
      rel: (p.rel ?? '').split(/\s+/).filter(Boolean),
      anchor: p.anchor === undefined ? null : absolute(p.anchor, base),
    });
  }
  return links;
}

// Option B: schema IRI -> context URL, from anchored payload-context links only.
export function anchoredContexts(header, base) {
  const map = new Map();
  for (const l of parseLinkHeader(header, base)) {
    if (l.anchor && l.target && l.rel.includes(PAYLOAD_CONTEXT_REL) && !map.has(l.anchor)) map.set(l.anchor, l.target);
  }
  return map;
}

// Option A: the root-level x-jsonld-context of a schema (string, object or array), or null.
export function schemaContext(schema) {
  return schema && typeof schema === 'object' && Object.hasOwn(schema, 'x-jsonld-context') ? schema['x-jsonld-context'] : null;
}

// Fetches JSON over https from an allow-listed host only, never following redirects or sending credentials.
async function fetchTrustedJson(url, hosts) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !hosts.includes(u.hostname)) throw new Error(`untrusted host, not fetching ${url}`);
  const res = await fetch(u, { redirect: 'error', headers: { accept: 'application/json, application/ld+json' } });
  if (!res.ok) throw new Error(`GET ${url} failed: HTTP ${res.status}`);
  return res.json();
}
export const fetchSchema = (url) => fetchTrustedJson(url, SCHEMA_HOSTS);
export const fetchContext = (url) => fetchTrustedJson(url, CONTEXT_HOSTS);

// Returns resolve(dataschema) -> { context: doc|null, via, source, warnings }, cached per dataschema.
// Order: the configured payload context (via 'config'), then each route of `discover` in order
// ('x-jsonld-context' needs loadSchema, 'anchor' needs linkHeader; via 'x-jsonld-context' or 'link-anchor'),
// then none (via null). Failures add a warning and fall through to the next route.
export function createResolver({
  config = readConfig(), discover = [], linkHeader, base, loadSchema, loadContext = fetchContext, fetchUrl,
} = {}) {
  const anchors = anchoredContexts(linkHeader, base);
  const cache = new Map();
  const viaLoadContext = (value) => materialize(value, loadContext);
  const routes = {
    async 'x-jsonld-context'(key, warnings) {
      if (!loadSchema || !key) return null;
      try {
        const value = schemaContext(await loadSchema(key));
        if (value === null) return null;
        try {
          const source = typeof value === 'string' ? value : 'inline';
          return { context: await viaLoadContext(value), via: 'x-jsonld-context', source, warnings };
        } catch (e) { warnings.push(`x-jsonld-context of ${key}: ${e.message}`); }
      } catch (e) { warnings.push(`schema ${key}: ${e.message}`); }
      return null;
    },
    async anchor(key, warnings) {
      if (!key || !anchors.has(key)) return null;
      const url = anchors.get(key);
      try {
        return { context: await viaLoadContext(url), via: 'link-anchor', source: url, warnings };
      } catch (e) { warnings.push(`anchored context ${url}: ${e.message}`); }
      return null;
    },
  };
  const resolveOnce = async (dataschema) => {
    const warnings = [];
    if (Object.hasOwn(config.payload, dataschema)) {
      const value = config.payload[dataschema];
      try {
        const context = await loadContextValue(value, { baseDir: config.baseDir, fetchUrl });
        return { context, via: 'config', source: typeof value === 'string' ? value : 'inline', warnings };
      } catch (e) { warnings.push(`config context for ${dataschema}: ${e.message}`); }
    }
    const key = absolute(dataschema, undefined);
    for (const mode of discover) {
      if (!Object.hasOwn(routes, mode)) throw new Error(`unknown discovery route "${mode}"`);
      const found = await routes[mode](key, warnings);
      if (found) return found;
    }
    return { context: null, via: null, source: null, warnings };
  };
  return (dataschema) => {
    if (!cache.has(dataschema)) cache.set(dataschema, resolveOnce(dataschema));
    return cache.get(dataschema);
  };
}
