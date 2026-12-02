const FEED_BASE = 'https://api.basisregisters.staging-vlaanderen.be/v3/feeds/wijzigingen/';
const DETAIL_BASE = 'https://api.basisregisters.staging-vlaanderen.be/v2/adressen/';

// Redirects are refused: fetch would forward x-api-key cross-origin.
// The key comes from GRAR_API_KEY and is only ever sent as the x-api-key header.
async function getJson(url, accept) {
  const key = process.env.GRAR_API_KEY;
  if (!key) throw new Error('GRAR_API_KEY is not set; export it before fetching from the GRAR API');
  const res = await fetch(url, { headers: { 'x-api-key': key, accept }, redirect: 'error' });
  if (!res.ok) throw new Error(`GET ${url} failed: HTTP ${res.status}`);
  return { res, body: await res.json() };
}

function assertNumeric(objectId) {
  if (!/^\d+$/.test(String(objectId))) throw new Error('objectId must be numeric');
}

// Fetches one changefeed page (a JSON array of CloudEvents). `base` is for tests.
export async function fetchPage(feed, pagina, base = FEED_BASE) {
  return (await fetchPageWithHeaders(feed, pagina, base)).events;
}

// Same as fetchPage, but also returns the page URL and its Link header (for context discovery).
export async function fetchPageWithHeaders(feed, pagina, base = FEED_BASE) {
  const url = `${base}${feed}?pagina=${encodeURIComponent(pagina)}`;
  const { res, body } = await getJson(url, 'application/json');
  return { url, link: res.headers.get('link'), events: body };
}

// Fetches all change events of one address (a JSON array of CloudEvents).
export async function fetchHistory(objectId, base = FEED_BASE) {
  assertNumeric(objectId);
  return (await getJson(`${base}adressen/${objectId}`, 'application/json')).body;
}

// Fetches the current JSON-LD detail of one address.
export async function fetchDetail(objectId, base = DETAIL_BASE) {
  assertNumeric(objectId);
  return (await getJson(`${base}${objectId}`, 'application/ld+json')).body;
}
