import { once } from 'node:events';
import { DataFactory, Writer } from 'n3';
import { PREFIXES, STREAM_IRI, memberQuads, streamQuads } from './member.js';

const { namedNode, quad } = DataFactory;

// Stream the selected members as Turtle to `out`, one member at a time.
export async function writeTurtle(store, selection, out) {
  const finished = new Promise((resolve, reject) => {
    out.once('finish', resolve);
    out.once('error', reject);
  });
  finished.catch(() => {});
  const writer = new Writer(out, { prefixes: PREFIXES, end: true });
  const stream = namedNode(STREAM_IRI);
  const member = namedNode(PREFIXES.tree + 'member');
  const write = async (quads) => {
    for (const q of quads) writer.addQuad(q);
    if (out.writableNeedDrain) await once(out, 'drain');
  };

  await write(streamQuads());
  for (const record of store.members(selection)) {
    await write([quad(stream, member, namedNode(record.puri)), ...memberQuads(record)]);
  }
  writer.end();
  await finished;
}
