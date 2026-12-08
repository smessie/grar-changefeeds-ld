import { envelopeToQuads, payloadToQuads, loadJson } from './rdf.js';
import { createResolver } from './discover.js';

const defaultEnvelopeCtx = loadJson(new URL('../contexts/envelope.jsonld', import.meta.url));

// Blank-node labels must stay unique across every event converted in this process.
let counter = 0;

// Converts one JSON CloudEvent to RDF. Never throws: a failure gives { error, quads: [] }.
// A missing or unknown dataschema is not an error: via is null and only the envelope is returned.
// warnings: why the context lookup failed (fetch errors); empty when the lookup succeeded.
// annulled: data is null (GRAR annulled the event in place); only the envelope is converted, without a lookup.
// envelopeContext is the envelope document (default contexts/envelope.jsonld; see envelopeContextOf in config.js).
// opts.index overrides the counter that numbers the blank-node prefixes (e<n>env_, e<n>pay_).
export async function eventToRdf(event, { resolve, envelopeContext = defaultEnvelopeCtx, index } = {}) {
  const n = index ?? counter++;
  const sourceId = String(event?.id ?? '');
  try {
    const envelope = await envelopeToQuads(event, envelopeContext, { blankNodePrefix: `e${n}env_` });
    if (event.data === null) {
      return { quads: envelope, dropped: [], via: null, warnings: [], error: null, sourceId, annulled: true };
    }
    const resolved = await (resolve ?? createResolver())(event.dataschema);
    const payload = await payloadToQuads(event, { resolved, blankNodePrefix: `e${n}pay_` });
    return {
      quads: [...envelope, ...payload.quads],
      dropped: payload.dropped,
      via: payload.context === null ? null : resolved.via,
      warnings: resolved?.warnings ?? [],
      error: null,
      sourceId,
      annulled: false,
    };
  } catch (e) {
    return { quads: [], dropped: [], via: null, warnings: [], error: e.message, sourceId, annulled: false };
  }
}

export async function eventsToRdf(events, { resolve = createResolver(), envelopeContext } = {}) {
  const out = [];
  for (const event of events) out.push(await eventToRdf(event, { resolve, envelopeContext }));
  return out;
}
