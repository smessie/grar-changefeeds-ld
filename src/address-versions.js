import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadJson } from './rdf.js';
import { fetchPageWithHeaders, fetchHistory, fetchDetail } from './fetch-page.js';
import { openStore } from './address-versions/store.js';
import { processEvents, historyStartReport } from './address-versions/process.js';
import { writeTurtle } from './address-versions/export.js';
import { verifyEntry } from './address-versions/verify.js';

const USAGE = `Usage:
  node src/address-versions.js [options] (--file <events.json>... | --pages <pagina>... | --address <objectId>...)
Options:
  --db <path>              SQLite state file (default out/address-versions.sqlite)
  --out <dir>              output directory (default out)
  --bootstrap              fetch the history of an address when its create event is not in the input
  --all                    export all members, not only those of this run
  --verify <objectId>...   compare the stored state with the register's address detail
Fetching (--pages, --address, --bootstrap, --verify) needs GRAR_API_KEY.`;

const MULTI = new Set(['--file', '--pages', '--address', '--verify']);
const SINGLE = new Set(['--db', '--out']);
const FLAGS = new Set(['--bootstrap', '--all']);

function parseArgs(argv) {
  const opts = { db: 'out/address-versions.sqlite', out: 'out', bootstrap: false, all: false, file: [], pages: [], address: [], verify: [] };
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
  return opts.file.length + opts.pages.length + opts.address.length ? opts : null;
}

const opts = parseArgs(process.argv.slice(2));
if (!opts) {
  console.error(USAGE);
  process.exit(1);
}

mkdirSync(dirname(opts.db), { recursive: true });
mkdirSync(opts.out, { recursive: true });

const store = openStore(opts.db);
const runId = store.startRun();
const fail = (label, e) => {
  console.error(`${label}: ${e.message}`);
  process.exitCode = 1;
};

try {
  // Collect the events of all inputs first, then apply them in one ordered pass.
  const events = [];
  const collect = (list) => {
    if (!Array.isArray(list)) throw new Error('expected a JSON array of events');
    events.push(...list);
  };
  for (const path of opts.file) {
    try {
      collect(loadJson(path));
    } catch (e) {
      fail(`file ${path}`, e);
    }
  }
  for (const pagina of opts.pages) {
    try {
      collect((await fetchPageWithHeaders('adressen', pagina)).events);
    } catch (e) {
      fail(`pagina ${pagina}`, e);
    }
  }
  for (const id of opts.address) {
    try {
      const history = await fetchHistory(id);
      collect(history);
      const report = historyStartReport(history, id, store.isProcessed);
      if (report) store.transaction(() => store.addReport(runId, report));
    } catch (e) {
      fail(`address ${id}`, e);
    }
  }
  const total = await processEvents(store, events, {
    runId,
    loadHistory: opts.bootstrap ? fetchHistory : undefined,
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
      { run: runId, ...total, reports, reportDetails: reportDetails.slice(0, 20), ...(verify && { verify }), output },
      null,
      2,
    ),
  );
} finally {
  store.close();
}
