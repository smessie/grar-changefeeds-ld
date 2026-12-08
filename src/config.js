// Payload and envelope contexts from a config file. A leaf module: node built-ins only.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_CONFIG_PATH = fileURLToPath(new URL('../contexts/config.json', import.meta.url));

const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// A context value is a string (path or https URL), an object, or an array of those.
// Strings inside an inline object are IRIs of the context itself and are not checked.
function checkValue(value, where) {
  for (const v of [value].flat()) {
    const scheme = typeof v === 'string' ? SCHEME.exec(v)?.[1] : null;
    if (scheme && scheme.toLowerCase() !== 'https') throw new Error(`${where}: only https URLs or paths are allowed, got "${v}"`);
  }
}

// Reads and validates a config file. Returns { baseDir, envelope, payload }.
export function readConfig(path = DEFAULT_CONFIG_PATH) {
  const fail = (msg) => { throw new Error(`${path}: ${msg}`); };
  let raw;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { fail(e.message); }
  if (!isObject(raw)) fail('the config must be a JSON object');
  if (!isObject(raw.payload)) fail('"payload" must be an object mapping dataschema to a context');
  if (raw.envelope !== undefined && !Array.isArray(raw.envelope)) fail('"envelope" must be an array');
  const envelope = raw.envelope ?? [];
  envelope.forEach((v, i) => { try { checkValue(v, `envelope[${i}]`); } catch (e) { fail(e.message); } });
  for (const [k, v] of Object.entries(raw.payload)) { try { checkValue(v, `payload["${k}"]`); } catch (e) { fail(e.message); } }
  return { baseDir: dirname(resolve(path)), envelope, payload: raw.payload };
}

// Fetches a context document over https only: no redirects, no credentials.
export async function fetchConfiguredContext(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error(`not an https URL: ${url}`);
  const res = await fetch(u, { redirect: 'error', credentials: 'omit', headers: { accept: 'application/ld+json, application/json' } });
  if (!res.ok) throw new Error(`GET ${url} failed: HTTP ${res.status}`);
  return res.json();
}

// Turns a context value into a document with "@context". loadString maps a string to a document
// (it decides what a string means); everything else is handled here.
export async function materialize(value, loadString) {
  const one = async (v) => {
    if (typeof v === 'string') return (await loadString(v))['@context'];
    if (isObject(v) && Object.hasOwn(v, '@context')) return v['@context'];
    return v;
  };
  if (Array.isArray(value)) return { '@context': (await Promise.all(value.map(one))).flat(Infinity) };
  if (isObject(value) && Object.hasOwn(value, '@context')) return value;
  return { '@context': await one(value) };
}

const urlCaches = new WeakMap();

// Loads a configured context value: an https URL is fetched (once per URL per process),
// any other string is a JSON file path relative to baseDir.
export async function loadContextValue(value, { baseDir, fetchUrl = fetchConfiguredContext }) {
  if (!urlCaches.has(fetchUrl)) urlCaches.set(fetchUrl, new Map());
  const cache = urlCaches.get(fetchUrl);
  return materialize(value, async (s) => {
    if (SCHEME.test(s)) {
      if (!cache.has(s)) cache.set(s, Promise.resolve().then(() => fetchUrl(s)));
      return cache.get(s);
    }
    return JSON.parse(readFileSync(resolve(baseDir, s), 'utf8'));
  });
}

const ENVELOPE_PATH = fileURLToPath(new URL('../contexts/envelope.jsonld', import.meta.url));

// The envelope context document: contexts/envelope.jsonld, followed by the configured extra contexts.
// The CloudEvents terms are @protected, so an extra context can only add terms.
export async function envelopeContextOf(config, { fetchUrl = fetchConfiguredContext } = {}) {
  const doc = JSON.parse(readFileSync(ENVELOPE_PATH, 'utf8'));
  if (!config.envelope.length) return doc;
  const extras = await Promise.all(config.envelope.map((v) => loadContextValue(v, { baseDir: config.baseDir, fetchUrl })));
  return { '@context': [doc['@context'], ...extras.flatMap((x) => [x['@context']].flat(Infinity))] };
}
