import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function openStore(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const owner = new DatabaseSync(join(directory, 'owner.sqlite'));
  try { owner.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE'); }
  catch (error) { owner.close(); throw new Error('The TestForge data directory already has an active owner or cannot be locked', { cause: error }); }
  let db;
  try {
    db = new DatabaseSync(join(directory, 'testforge.sqlite'));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > 1) throw new Error('This database was created by a newer version of TestForge');
    if (version === 0) db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE records (
      kind TEXT NOT NULL, id TEXT PRIMARY KEY, project TEXT,
      created TEXT NOT NULL, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX records_project ON records(kind, project, created);
    CREATE TABLE events (
      seq INTEGER PRIMARY KEY, job TEXT REFERENCES records(id) ON DELETE CASCADE,
      at TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX events_job ON events(job, seq);
    PRAGMA user_version = 1;
    COMMIT;
    `);
  } catch (error) {
    db?.close();
    owner.close();
    throw error;
  }
  const read = row => row && ({ ...JSON.parse(row.payload), id: row.id, created: row.created, project: row.project });
  const statements = {
    insert: db.prepare('INSERT INTO records VALUES(?, ?, ?, ?, ?)'),
    get: db.prepare('SELECT * FROM records WHERE kind=? AND id=?'),
    list: db.prepare('SELECT * FROM records WHERE kind=? AND project IS ? ORDER BY created DESC, rowid DESC'),
    all: db.prepare('SELECT * FROM records WHERE kind=? ORDER BY created ASC, rowid ASC'),
    update: db.prepare('UPDATE records SET payload=? WHERE kind=? AND id=?'),
    remove: db.prepare('DELETE FROM records WHERE kind=? AND id=?'),
    event: db.prepare('INSERT INTO events(job, at, type, payload) VALUES(?, ?, ?, ?)'),
    events: db.prepare('SELECT seq, at, type, payload FROM events WHERE job=? AND seq>? ORDER BY seq LIMIT 500')
  };
  const store = {
    add(kind, project, payload) {
      const id = randomUUID();
      const created = new Date().toISOString();
      statements.insert.run(kind, id, project, created, JSON.stringify(payload));
      return { ...payload, id, created, project };
    },
    get: (kind, id) => read(statements.get.get(kind, id)),
    list: (kind, project = null) => statements.list.all(kind, project).map(read),
    all: kind => statements.all.all(kind).map(read),
    update(kind, id, patch) {
      const current = store.get(kind, id);
      if (!current) return;
      const { id: recordId, created, project, ...payload } = { ...current, ...patch };
      statements.update.run(JSON.stringify(payload), kind, id);
      return { ...payload, id: recordId, created, project };
    },
    remove: (kind, id) => statements.remove.run(kind, id),
    transaction(work) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = work();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    event(job, type, payload) {
      statements.event.run(job, new Date().toISOString(), type, JSON.stringify(payload));
    },
    events: (job, after = 0) => statements.events.all(job, after).map(row => ({ ...row, payload: JSON.parse(row.payload) })),
    close() {
      try { db.close(); } finally { owner.close(); }
    }
  };
  return store;
}
