import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Simulates the GRAR change feed with the headers GRAR is expected to add:
// Link (envelope context), X-Page-Complete and ETag. Listens on localhost only by default.
const UPSTREAM_BASE = 'https://api.basisregisters.staging-vlaanderen.be/v3/feeds/wijzigingen/';
const CONTEXT_FILE = new URL('../contexts/envelope.jsonld', import.meta.url);
const CONTENT_TYPE = 'application/cloudevents-batch+json';

// Default upstream fetch: redirects are refused so the key is never forwarded cross-origin.
async function fetchUpstream(url, headers) {
  const res = await fetch(url, { headers, redirect: 'error' });
  return { status: res.status, body: await res.text(), headers: Object.fromEntries(res.headers) };
}

export function createFeedServer({
  mode,
  fixtures = [],
  feed = 'adressen',
  pageSize = 100,
  contextPath = '/contexts/envelope.jsonld',
  port = 8090,
  link = true,
  apiKey,
  fetchUpstream: upstream = fetchUpstream,
}) {
  if (mode !== 'fixtures' && mode !== 'proxy') throw new Error("mode must be 'fixtures' or 'proxy'");
  const events = mode === 'fixtures'
    ? fixtures.flatMap((f) => JSON.parse(readFileSync(f, 'utf8'))).sort((a, b) => Number(a.id) - Number(b.id))
    : [];

  const linkFor = (req) => {
    const host = req.headers.host || `127.0.0.1:${port}`;
    return `<http://${host}${contextPath}>; rel="http://www.w3.org/ns/json-ld#context"; type="application/ld+json"`;
  };
  const text = (res, status, message) => {
    res.writeHead(status, { 'Content-Type': 'text/plain' });
    res.end(`${message}\n`);
  };

  async function page(req, res, pagina) {
    let body;
    let complete;
    let etag;
    if (mode === 'fixtures') {
      const slice = events.slice((pagina - 1) * pageSize, pagina * pageSize);
      body = JSON.stringify(slice);
      complete = slice.length === pageSize ? 'True' : 'False';
    } else {
      const headers = { 'x-api-key': apiKey, accept: 'application/json' };
      if (req.headers['if-none-match']) headers['if-none-match'] = req.headers['if-none-match'];
      let up;
      try {
        up = await upstream(`${UPSTREAM_BASE}${feed}?pagina=${pagina}`, headers);
      } catch {
        return text(res, 502, 'upstream request failed');
      }
      body = up.body;
      complete = up.headers['x-page-complete'];
      etag = up.headers.etag;
      if (up.status !== 200 && up.status !== 304) return text(res, up.status, `upstream answered HTTP ${up.status}`);
      if (up.status === 304) body = '';
    }
    etag ??= `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;
    const out = { 'Content-Type': CONTENT_TYPE, ETag: etag };
    if (link) out.Link = linkFor(req);
    if (complete !== undefined) out['X-Page-Complete'] = complete;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, out);
      return res.end();
    }
    console.log(`Served page:${pagina}`);
    res.writeHead(200, out);
    res.end(body);
  }

  return createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') return text(res, 405, 'method not allowed');
    if (url.pathname === contextPath) {
      res.writeHead(200, { 'Content-Type': 'application/ld+json' });
      return res.end(readFileSync(CONTEXT_FILE));
    }
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length !== 1) return text(res, 404, 'not found');
    if (segments[0] !== feed && mode === 'proxy') return text(res, 400, `unknown feed; this simulator serves ${feed}`);
    const raw = url.searchParams.get('pagina');
    if (raw === null || !/^[1-9]\d*$/.test(raw)) return text(res, 400, 'pagina must be a positive integer');
    page(req, res, Number(raw)).catch(() => text(res, 500, 'internal error'));
  });
}

const USAGE = `Usage:
  npm run simulate-feed -- --fixtures <events.json>... [--port 8090] [--page-size 100] [--feed adressen] [--host 127.0.0.1]
  npm run simulate-feed -- --proxy <feed> [--port 8090] [--host 127.0.0.1]      (needs GRAR_API_KEY)
  --no-link: no Link header, as the feed is today (the pipeline must set its envelope-context).
  --host: the address to listen on, default 127.0.0.1. Use 0.0.0.0 only when Docker cannot reach 127.0.0.1 (e.g. WSL):
          in proxy mode anyone who can reach that address then fetches the feed with your GRAR_API_KEY.`;

// Parses the command line into the server options and the address to listen on.
export function parseArgs(argv, env = process.env) {
  const args = [...argv];
  const take = (name) => {
    const i = args.indexOf(name);
    if (i === -1) return undefined;
    const [, value] = args.splice(i, 2);
    if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`);
    return value;
  };
  const noLink = args.indexOf('--no-link');
  if (noLink !== -1) args.splice(noLink, 1);
  const host = take('--host') ?? '127.0.0.1';
  const port = Number(take('--port') ?? 8090);
  const pageSize = Number(take('--page-size') ?? 100);
  const proxy = take('--proxy');
  const fixtureIdx = args.indexOf('--fixtures');
  let feed = take('--feed') ?? 'adressen';
  if (!Number.isInteger(port) || port < 0 || !Number.isInteger(pageSize) || pageSize < 1) throw new Error('--port and --page-size must be integers');
  let options;
  if (proxy) {
    if (!env.GRAR_API_KEY) throw new Error('GRAR_API_KEY is not set; put it in .env or export it to use --proxy');
    feed = proxy;
    options = { mode: 'proxy', feed, port, link: noLink === -1, apiKey: env.GRAR_API_KEY };
  } else if (fixtureIdx !== -1) {
    const files = args.slice(fixtureIdx + 1).filter((a) => !a.startsWith('--'));
    if (!files.length) throw new Error('--fixtures needs at least one file');
    options = { mode: 'fixtures', fixtures: files, feed, pageSize, port, link: noLink === -1 };
  } else {
    throw new Error('give --fixtures or --proxy');
  }
  return { options, host };
}

function main(argv) {
  try {
    const { options, host } = parseArgs(argv);
    createFeedServer(options).listen(options.port, host, function () {
      console.log(`Simulating /${options.feed} on http://${host}:${this.address().port}/${options.feed}?pagina=1 (${options.mode})`);
      if (host !== '127.0.0.1' && host !== 'localhost' && options.mode === 'proxy') {
        console.warn(`Listening on ${host}: anyone who can reach it fetches the feed with your GRAR_API_KEY.`);
      }
    });
  } catch (e) {
    console.error(`${e.message}\n${USAGE}`);
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
