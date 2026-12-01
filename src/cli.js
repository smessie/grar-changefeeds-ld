import { mkdirSync, writeFileSync } from 'node:fs';
import { loadJson } from './rdf.js';
import { fetchPage } from './fetch-page.js';
import { summarize } from './summarize.js';

const USAGE = `Usage:
  node src/cli.js adressen <pagina...>        fetch pages (needs GRAR_API_KEY)
  node src/cli.js --file <events.json> [name] convert a local JSON array of events`;

async function convert(events, name) {
  const { turtle, ...summary } = await summarize(events);
  mkdirSync('out', { recursive: true });
  writeFileSync(`out/${name}.ttl`, turtle);
  return summary;
}

const [first, ...rest] = process.argv.slice(2);
if (first === '--file' && rest[0]) {
  const name = rest[1] ?? 'local';
  console.log(JSON.stringify(await convert(loadJson(rest[0]), name), null, 2));
} else if (first === 'adressen' && rest.length) {
  for (const pagina of rest) {
    try {
      const summary = await convert(await fetchPage('adressen', pagina), `adressen-${pagina}`);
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
