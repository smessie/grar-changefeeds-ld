const FEED_BASE = 'https://api.basisregisters.staging-vlaanderen.be/v3/feeds/wijzigingen/';

// Fetches one changefeed page (a JSON array of CloudEvents).
// Redirects are refused: fetch would forward x-api-key cross-origin. `base` is for tests.
// The key comes from GRAR_API_KEY and is only ever sent as the x-api-key header.
export async function fetchPage(feed, pagina, base = FEED_BASE) {
  const key = process.env.GRAR_API_KEY;
  if (!key) throw new Error('GRAR_API_KEY is not set; export it before fetching from the GRAR API');
  const url = `${base}${feed}?pagina=${encodeURIComponent(pagina)}`;
  const res = await fetch(url, { headers: { 'x-api-key': key, accept: 'application/json' }, redirect: 'error' });
  if (!res.ok) throw new Error(`GET ${url} failed: HTTP ${res.status}`);
  return res.json();
}
