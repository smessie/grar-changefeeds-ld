// SQLite state store for address versions (built-in node:sqlite).
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS processed (
  ce_id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS state (
  object_id TEXT PRIMARY KEY,
  attrs TEXT NOT NULL,
  deleted INTEGER NOT NULL,
  versie_id TEXT NOT NULL,
  ce_id INTEGER
);
CREATE TABLE IF NOT EXISTS member (
  puri TEXT PRIMARY KEY,
  object_id TEXT NOT NULL,
  versie_id TEXT NOT NULL,
  ce_id INTEGER NOT NULL,
  time TEXT,
  event_type TEXT,
  tombstone INTEGER NOT NULL,
  attrs TEXT NOT NULL,
  run_id INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS member_run ON member (run_id, ce_id);
CREATE INDEX IF NOT EXISTS member_ce ON member (ce_id);
CREATE TABLE IF NOT EXISTS report (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  ce_id TEXT,
  object_id TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS report_run ON report (run_id, id);
`;

const toMember = (row) => ({
  puri: row.puri,
  objectId: row.object_id,
  versieId: row.versie_id,
  ceId: String(row.ce_id),
  time: row.time,
  eventType: row.event_type,
  tombstone: row.tombstone === 1,
  attrs: JSON.parse(row.attrs),
});

export function openStore(path = ':memory:') {
  const db = new DatabaseSync(path, { readBigInts: false });
  db.exec(SCHEMA);
  // State files from before the out-of-order guard lack state.ce_id.
  if (!db.prepare('PRAGMA table_info(state)').all().some((c) => c.name === 'ce_id')) {
    db.exec('ALTER TABLE state ADD COLUMN ce_id INTEGER');
  }

  const q = {
    startRun: db.prepare('INSERT INTO runs (started_at) VALUES (?)'),
    isProcessed: db.prepare('SELECT 1 AS x FROM processed WHERE ce_id = ?'),
    markProcessed: db.prepare(
      `INSERT INTO processed (ce_id, run_id) VALUES (?, ?)
       ON CONFLICT (ce_id) DO UPDATE SET run_id = excluded.run_id`,
    ),
    getState: db.prepare('SELECT attrs, deleted, versie_id FROM state WHERE object_id = ?'),
    lastCeId: db.prepare('SELECT ce_id FROM state WHERE object_id = ?'),
    putState: db.prepare(
      `INSERT INTO state (object_id, attrs, deleted, versie_id, ce_id) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (object_id) DO UPDATE SET
         attrs = excluded.attrs, deleted = excluded.deleted, versie_id = excluded.versie_id,
         ce_id = excluded.ce_id`,
    ),
    getMember: db.prepare('SELECT * FROM member WHERE puri = ?'),
    putMember: db.prepare(
      `INSERT INTO member
         (puri, object_id, versie_id, ce_id, time, event_type, tombstone, attrs, run_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (puri) DO UPDATE SET
         object_id = excluded.object_id, versie_id = excluded.versie_id,
         ce_id = excluded.ce_id, time = excluded.time, event_type = excluded.event_type,
         tombstone = excluded.tombstone, attrs = excluded.attrs, run_id = excluded.run_id`,
    ),
    addReport: db.prepare(
      'INSERT INTO report (run_id, kind, ce_id, object_id, detail) VALUES (?, ?, ?, ?, ?)',
    ),
    reports: db.prepare(
      'SELECT kind, ce_id, object_id, detail FROM report WHERE run_id = ? ORDER BY id',
    ),
    membersRun: db.prepare('SELECT * FROM member WHERE run_id = ? ORDER BY ce_id ASC'),
    membersAll: db.prepare('SELECT * FROM member ORDER BY ce_id ASC'),
  };

  return {
    startRun() {
      const { lastInsertRowid } = q.startRun.run(new Date().toISOString());
      return Number(lastInsertRowid);
    },
    isProcessed: (ceId) => q.isProcessed.get(Number(ceId)) !== undefined,
    markProcessed(ceId, runId) {
      q.markProcessed.run(Number(ceId), runId);
    },
    getState(objectId) {
      const row = q.getState.get(objectId);
      if (!row) return null;
      return { attrs: JSON.parse(row.attrs), deleted: row.deleted === 1, versieId: row.versie_id };
    },
    // ceId: the event that produced this state (for the out-of-order guard).
    putState(objectId, state, ceId = null) {
      q.putState.run(
        objectId,
        JSON.stringify(state.attrs),
        state.deleted ? 1 : 0,
        state.versieId,
        ceId === null ? null : Number(ceId),
      );
    },
    lastCeId(objectId) {
      const row = q.lastCeId.get(objectId);
      return row?.ce_id == null ? null : Number(row.ce_id);
    },
    putMember(record, runId) {
      const old = q.getMember.get(record.puri);
      q.putMember.run(
        record.puri,
        record.objectId,
        record.versieId,
        Number(record.ceId),
        record.time,
        record.eventType,
        record.tombstone ? 1 : 0,
        JSON.stringify(record.attrs),
        runId,
      );
      return old ? toMember(old) : null;
    },
    addReport(runId, report) {
      q.addReport.run(runId, report.kind, report.ceId ?? null, report.objectId ?? null, report.detail ?? null);
    },
    reports(runId) {
      return q.reports.all(runId).map((r) => ({
        kind: r.kind,
        ceId: r.ce_id,
        objectId: r.object_id,
        detail: r.detail,
      }));
    },
    *members(selector) {
      const it = selector?.all ? q.membersAll.iterate() : q.membersRun.iterate(selector.runId);
      for (const row of it) yield toMember(row);
    },
    transaction(fn) {
      db.exec('BEGIN');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    close() {
      db.close();
    },
  };
}
