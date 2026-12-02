import { mkdirSync, writeFileSync } from 'node:fs';
import { loadJson } from './rdf.js';
import { fetchPageWithHeaders } from './fetch-page.js';
import { summarize } from './summarize.js';
import { createResolver, fetchSchema } from './discover.js';
import { SIMULATIONS, simulatedResolver } from './simulate.js';

const USAGE = `Usage:
  node src/cli.js adressen <pagina...>        fetch pages (needs GRAR_API_KEY)
  node src/cli.js --file <events.json> [name] convert a local JSON array of events
Option:
  --simulate <${SIMULATIONS.join('|')}>  find payload contexts as if GRAR had adopted that option`;

async function convert(events, name, resolve) {
  const { turtle, ...summary } = await summarize(events, { resolve });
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

const [first, ...rest] = args;
if (first === '--file' && rest[0]) {
  const name = rest[1] ?? (simulate ? `local-${simulate}` : 'local');
  const resolve = simulate ? simulatedResolver(simulate) : undefined;
  console.log(JSON.stringify(await convert(loadJson(rest[0]), name, resolve), null, 2));
} else if (first === 'adressen' && rest.length) {
  for (const pagina of rest) {
    try {
      const page = await fetchPageWithHeaders('adressen', pagina);
      // Live: try the schema's x-jsonld-context, then an anchored Link header, then the local table.
      const resolve = simulate
        ? simulatedResolver(simulate)
        : createResolver({ linkHeader: page.link, base: page.url, loadSchema: fetchSchema });
      const summary = await convert(page.events, `adressen-${pagina}`, resolve);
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
