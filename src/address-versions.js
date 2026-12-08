import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadJson } from './rdf.js';
import { fetchPageWithHeaders, fetchHistory, fetchDetail } from './fetch-page.js';
import { openStore } from './address-versions/store.js';
import { processEvents, historyStartReport } from './address-versions/process.js';
import { writeTurtle } from './address-versions/export.js';
import { verifyEntry } from './address-versions/verify.js';
import { eventsToRdf } from './event-rdf.js';
import { createResolver, fetchSchema } from './discover.js';
import { DEFAULT_CONFIG_PATH, readConfig, envelopeContextOf } from './config.js';
import { SIMULATIONS, simulatedResolver } from './simulate.js';

const USAGE = `Usage:
  node src/address-versions.js [options] (--file <events.json>... | --pages <pagina>... | --address <objectId>...)
Options:
  --db <path>              SQLite state file (default out/address-versions.sqlite)
  --out <dir>              output directory (default out)
  --bootstrap              fetch the history of an address when its create event is not in the input
  --all                    export all members, not only those of this run
  --repair                 rebuild the state from the address history on an oudeWaarde mismatch
  --verify <objectId>...   compare the stored state with the register's address detail
  --contexts <file>        payload and envelope contexts (default ${DEFAULT_CONFIG_PATH})
  --discover <x-jsonld-context|anchor>...
                           also look for payload contexts this way when the config has none (in the order given)
  --simulate <${SIMULATIONS.join('|')}>
                           find payload contexts as if GRAR had adopted that option
Fetching (--pages, --address, --bootstrap, --repair, --verify) needs GRAR_API_KEY.`;

const MULTI = new Set(['--file', '--pages', '--address', '--verify', '--discover']);
const SINGLE = new Set(['--db', '--out', '--simulate', '--contexts']);
const DISCOVER = ['x-jsonld-context', 'anchor'];
const FLAGS = new Set(['--bootstrap', '--all', '--repair']);

function parseArgs(argv) {
  const opts = {
    db: 'out/address-versions.sqlite',
    out: 'out',
    simulate: null,
    contexts: DEFAULT_CONFIG_PATH,
    discover: [],
    bootstrap: false,
    all: false,
    repair: false,
    file: [],
    pages: [],
    address: [],
    verify: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (FLAGS.has(arg)) opts[arg.slice(2)] = true;
    else if (SINGLE.has(arg)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) return null;
      opts[arg.slice(2)] = value;
    } else if (MULTI.has(arg)) {
      const values = [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) values.push(argv[++i]);
      if (!values.length) return null;
      opts[arg.slice(2)].push(...values);
    } else return null;
  }
  if (opts.simulate !== null && !SIMULATIONS.includes(opts.simulate)) return null;
  if (!opts.discover.every((m) => DISCOVER.includes(m))) return null;
  return opts.file.length + opts.pages.length + opts.address.length ? opts : null;
}

const opts = parseArgs(process.argv.slice(2));
if (!opts) {
  console.error(USAGE);
  process.exit(1);
}

let config;
let envelopeContext;
try {
  config = readConfig(opts.contexts);
  envelopeContext = await envelopeContextOf(config);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
// Schemas are fetched only when asked for with --discover x-jsonld-context.
const loadSchema = opts.discover.includes('x-jsonld-context') ? fetchSchema : undefined;
const resolverFor = (extra) => createResolver({ config, discover: opts.discover, loadSchema, ...extra });

mkdirSync(dirname(opts.db), { recursive: true });
mkdirSync(opts.out, { recursive: true });

let store;
try {
  store = openStore(opts.db);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
const runId = store.startRun();
const fail = (label, e) => {
  console.error(`${label}: ${e.message}`);
  process.exitCode = 1;
};

// With --simulate, every input uses the simulated resolver. Without, every input uses the configured
// contexts, plus the routes named by --discover.
const simulated = opts.simulate ? simulatedResolver(opts.simulate) : null;
const fileResolver = simulated ?? resolverFor();
const liveResolver = simulated ?? resolverFor();
const pageResolver = (page) => simulated ?? resolverFor({ linkHeader: page.link, base: page.url });

const historyRdf = async (id) => eventsToRdf(await fetchHistory(id), { resolve: liveResolver, envelopeContext });

try {
  // Convert the events of all inputs to RDF first, then apply them in one ordered pass.
  const events = [];
  const discovery = {};
  const collect = async (list, resolve) => {
    if (!Array.isArray(list)) throw new Error('expected a JSON array of events');
    const rdf = await eventsToRdf(list, { resolve, envelopeContext });
    for (const e of rdf) discovery[e.via ?? 'none'] = (discovery[e.via ?? 'none'] ?? 0) + 1;
    events.push(...rdf);
    return rdf;
  };
  for (const path of opts.file) {
    try {
      await collect(loadJson(path), fileResolver);
    } catch (e) {
      fail(`file ${path}`, e);
    }
  }
  for (const pagina of opts.pages) {
    try {
      const page = await fetchPageWithHeaders('adressen', pagina);
      await collect(page.events, pageResolver(page));
    } catch (e) {
      fail(`pagina ${pagina}`, e);
    }
  }
  for (const id of opts.address) {
    try {
      const history = await collect(await fetchHistory(id), liveResolver);
      const report = historyStartReport(history, id, store.isProcessed);
      if (report) store.transaction(() => store.addReport(runId, report));
    } catch (e) {
      fail(`address ${id}`, e);
    }
  }
  const total = await processEvents(store, events, {
    runId,
    loadHistory: opts.bootstrap || opts.repair ? historyRdf : undefined,
    bootstrap: opts.bootstrap,
    repair: opts.repair,
  });

  let verify;
  if (opts.verify.length) {
    verify = {};
    for (const id of opts.verify) {
      const state = store.getState(id);
      if (!state) {
        verify[id] = 'no state';
        continue;
      }
      try {
        verify[id] = verifyEntry(state, await fetchDetail(id));
      } catch (e) {
        verify[id] = { ...(state.deleted && { deleted: true }), error: e.message };
        fail(`verify ${id}`, e);
      }
    }
  }

  const output = join(opts.out, opts.all ? 'address-versions-all.ttl' : `address-versions-${runId}.ttl`);
  const out = createWriteStream(output);
  await writeTurtle(store, opts.all ? { all: true } : { runId }, out);

  const reportDetails = store.reports(runId);
  const reports = {};
  for (const r of reportDetails) reports[r.kind] = (reports[r.kind] ?? 0) + 1;
  console.log(
    JSON.stringify(
      { run: runId, ...total, discovery, reports, reportDetails: reportDetails.slice(0, 20), ...(verify && { verify }), output },
      null,
      2,
    ),
  );
} finally {
  store.close();
}
