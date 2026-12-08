import { mkdirSync, writeFileSync } from 'node:fs';
import { loadJson } from './rdf.js';
import { fetchPageWithHeaders } from './fetch-page.js';
import { summarize } from './summarize.js';
import { createResolver, fetchSchema } from './discover.js';
import { DEFAULT_CONFIG_PATH, readConfig, envelopeContextOf } from './config.js';
import { SIMULATIONS, simulatedResolver } from './simulate.js';

// The v3 change feeds on the GRAR staging API.
const FEEDS = ['adressen', 'gebouwen', 'gebouweenheden', 'gemeenten', 'percelen', 'postinfo', 'straatnamen'];

const USAGE = `Usage:
  node src/cli.js <feed> <pagina...>          fetch pages of a feed (needs GRAR_API_KEY)
                                              feed: ${FEEDS.join(', ')}
  node src/cli.js --file <events.json> [name] convert a local JSON array of events
Options:
  --contexts <file>   payload and envelope contexts (default ${DEFAULT_CONFIG_PATH})
  --discover <x-jsonld-context|anchor>...
                      also look for payload contexts this way when the config has none (in the order given)
  --simulate <${SIMULATIONS.join('|')}>  find payload contexts as if GRAR had adopted that option`;

async function convert(events, name, resolve, envelopeContext) {
  const { turtle, ...summary } = await summarize(events, { resolve, envelopeContext });
  mkdirSync('out', { recursive: true });
  writeFileSync(`out/${name}.ttl`, turtle);
  return summary;
}

const args = process.argv.slice(2);
const simIndex = args.indexOf('--simulate');
let simulate = null;
if (simIndex !== -1) {
  simulate = args[simIndex + 1];
  args.splice(simIndex, 2);
  if (!SIMULATIONS.includes(simulate)) {
    console.error(USAGE);
    process.exit(1);
  }
}

const DISCOVER = ['x-jsonld-context', 'anchor'];
let contexts = DEFAULT_CONFIG_PATH;
const ctxIndex = args.indexOf('--contexts');
if (ctxIndex !== -1) {
  contexts = args[ctxIndex + 1];
  args.splice(ctxIndex, 2);
  if (contexts === undefined || contexts.startsWith('--')) {
    console.error(USAGE);
    process.exit(1);
  }
}
// --discover takes one or more values and may be repeated.
const discover = [];
for (let i = args.indexOf('--discover'); i !== -1; i = args.indexOf('--discover')) {
  let n = 1;
  while (DISCOVER.includes(args[i + n])) discover.push(args[i + n++]);
  if (n === 1) {
    console.error(USAGE);
    process.exit(1);
  }
  args.splice(i, n);
}

let config;
let envelopeContext;
try {
  config = readConfig(contexts);
  envelopeContext = await envelopeContextOf(config);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
// Schemas are fetched only when asked for with --discover x-jsonld-context.
const loadSchema = discover.includes('x-jsonld-context') ? fetchSchema : undefined;

const [first, ...rest] = args;
if (first === '--file' && rest[0]) {
  const name = rest[1] ?? (simulate ? `local-${simulate}` : 'local');
  const resolve = simulate ? simulatedResolver(simulate) : createResolver({ config, discover, loadSchema });
  console.log(JSON.stringify(await convert(loadJson(rest[0]), name, resolve, envelopeContext), null, 2));
} else if (FEEDS.includes(first) && rest.length) {
  for (const pagina of rest) {
    try {
      const page = await fetchPageWithHeaders(first, pagina);
      // Live: the configured contexts; discovery (x-jsonld-context, anchored Link header) is opt-in.
      const resolve = simulate
        ? simulatedResolver(simulate)
        : createResolver({ config, discover, loadSchema, linkHeader: page.link, base: page.url });
      const summary = await convert(page.events, `${first}-${pagina}`, resolve, envelopeContext);
      console.log(JSON.stringify({ pagina, ...summary }, null, 2));
    } catch (e) {
      console.error(`pagina ${pagina}: ${e.message}`);
      process.exitCode = 1;
    }
  }
} else {
  console.error(USAGE);
  process.exit(1);
}
