import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { DataFactory, Writer } from 'n3';
import { PREFIXES, STREAM_IRI, memberQuads, streamQuads } from './member.js';

const { namedNode, quad } = DataFactory;

const closedError = () => new Error('output stream closed before the export finished');

// Stream the selected members as Turtle to `out`, one member at a time.
// Rejects if `out` errors or is destroyed before it finishes.
export async function writeTurtle(store, selection, out) {
  const done = finished(out);
  done.catch(() => {});
  const writer = new Writer(out, { prefixes: PREFIXES, end: true });
  const stream = namedNode(STREAM_IRI);
  const member = namedNode(PREFIXES.tree + 'member');
  const write = async (quads) => {
    for (const q of quads) writer.addQuad(q);
    if (out.destroyed) throw out.errored ?? closedError();
    if (out.writableNeedDrain) {
      const ac = new AbortController();
      await Promise.race([once(out, 'drain', { signal: ac.signal }), done.then(() => { throw out.errored ?? closedError(); })])
        .finally(() => ac.abort());
    }
  };

  await write(streamQuads());
  for (const record of store.members(selection)) {
    await write([quad(stream, member, namedNode(record.puri)), ...memberQuads(record)]);
  }
  writer.end();
  await done;
}
