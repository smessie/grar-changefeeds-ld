import { Writer } from 'n3';
import { envelopeToQuads, envelopeDropped, payloadToQuads, loadJson } from './rdf.js';
import { createResolver } from './discover.js';

const PREFIXES = {
  ce: 'https://w3id.org/cloudevents#',
  cf: 'https://implementatie.data.vlaanderen.be/ns/basisregisters/changefeeds#',
  generiek: 'https://data.vlaanderen.be/ns/generiek#',
  geo: 'http://www.opengis.net/ont/geosparql#',
  sf: 'http://www.opengis.net/ont/sf#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
};
const HEADER = Object.entries(PREFIXES).map(([p, i]) => `@prefix ${p}: <${i}> .\n`).join('');

const defaultEnvelopeCtx = loadJson(new URL('../contexts/envelope.jsonld', import.meta.url));

// Untrusted values go into a Turtle comment: strip anything that could end the line.
const oneLine = (v) => String(v).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ');

// Third segment of "basisregisters.address.create.v1" -> "create"; corrections keep their prefix
// ("basisregisters.address.correction.update.v1" -> "correction.update").
const kindOf = (type) => {
  const parts = String(type).split('.');
  if (parts[2] === 'correction' && parts[3]) return `correction.${parts[3]}`;
  return parts[2] ?? String(type);
};

function toTurtle(quads) {
  let out = '';
  const writer = new Writer({ prefixes: PREFIXES });
  writer.addQuads(quads);
  writer.end((_, r) => { out = r; });
  return out.replace(/^@prefix .*\n/gm, '').replace(/^\n+/, '');
}

// Converts events to Turtle and reports what the contexts did and did not cover.
// A failing event is recorded in `errors` and does not stop the rest.
// opts.envelopeContext replaces the envelope document (see envelopeContextOf in config.js).
// opts.resolve (from discover.js createResolver) finds each payload context; by default only the
// configured contexts are used. `discovery` counts events per route (x-jsonld-context, link-anchor, config, none).
export async function summarize(events, opts = {}) {
  const resolve = opts.resolve ?? createResolver();
  const envelopeCtx = opts.envelopeContext ?? defaultEnvelopeCtx;
  const discovery = {};
  const warnings = new Set();
  const counts = {};
  const noContext = [];
  const dropped = new Set();
  const envDropped = new Set();
  const errors = [];
  let turtle = HEADER;
  for (const [i, event] of events.entries()) {
    try {
      const envelope = await envelopeToQuads(event, envelopeCtx, { blankNodePrefix: `e${i}env_` });
      const resolved = await resolve(event.dataschema);
      resolved.warnings.forEach((w) => warnings.add(w));
      const payload = await payloadToQuads(event, { resolved, blankNodePrefix: `e${i}pay_` });
      const via = resolved.via ?? 'none';
      discovery[via] = (discovery[via] ?? 0) + 1;
      const kind = kindOf(event.type);
      counts[kind] = (counts[kind] ?? 0) + 1;
      if (payload.context === null) noContext.push(event.id);
      payload.dropped.forEach((k) => dropped.add(k));
      envelopeDropped(event, envelopeCtx).forEach((k) => envDropped.add(k));
      turtle += `\n# ce:id ${oneLine(event.id)} — ${oneLine(kind)}\n`;
      turtle += toTurtle(envelope);
      if (payload.quads.length) turtle += '\n' + toTurtle(payload.quads);
    } catch (e) {
      errors.push({ id: event?.id, message: e.message });
    }
  }
  return {
    counts, discovery, noContext, dropped: [...dropped].sort(), envelopeDropped: [...envDropped].sort(),
    warnings: [...warnings], errors, turtle,
  };
}
