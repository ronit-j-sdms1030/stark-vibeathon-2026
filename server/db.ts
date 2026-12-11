import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { UPPER_TABLES } from './layout.ts';

export type DB = DatabaseSync;

/**
 * Schema. Instants are INTEGER epoch milliseconds (UTC).
 * reservations.block_start/block_end hold the scheduling window
 * [visit start, visit start + duration + cleanup). The visit start is the
 * booked start, or the actual seating time once the party is seated.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  id                   INTEGER PRIMARY KEY CHECK (id = 1),
  name                 TEXT    NOT NULL,
  timezone             TEXT    NOT NULL,
  open_minute          INTEGER NOT NULL CHECK (open_minute BETWEEN 0 AND 1439),
  close_minute         INTEGER NOT NULL CHECK (close_minute BETWEEN 1 AND 1440),
  default_duration_min INTEGER NOT NULL CHECK (default_duration_min BETWEEN 15 AND 360),
  default_cleanup_min  INTEGER NOT NULL CHECK (default_cleanup_min BETWEEN 0 AND 120),
  demo_clock_ms        INTEGER,
  CHECK (close_minute > open_minute)
);

CREATE TABLE IF NOT EXISTS tables (
  id         TEXT    PRIMARY KEY,
  capacity   INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 20),
  zone       TEXT    NOT NULL,
  shape      TEXT    NOT NULL CHECK (shape IN ('round', 'square', 'rect')),
  x          REAL    NOT NULL,
  y          REAL    NOT NULL,
  status     TEXT    NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'occupied', 'cleaning')),
  updated_at INTEGER NOT NULL,
  floor TEXT NOT NULL DEFAULT 'ground' CHECK (floor IN ('ground','upper')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1))
);

CREATE TABLE IF NOT EXISTS reservations (
  id           TEXT    PRIMARY KEY,
  guest_name   TEXT    NOT NULL CHECK (length(guest_name) BETWEEN 1 AND 80),
  guest_email TEXT NOT NULL DEFAULT '',
  guest_phone TEXT NOT NULL DEFAULT '',
  special_request TEXT NOT NULL DEFAULT '',
  booking_reference TEXT NOT NULL DEFAULT '', 
  party_size   INTEGER NOT NULL CHECK (party_size BETWEEN 1 AND 50),
  table_id     TEXT    NOT NULL REFERENCES tables(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  source       TEXT    NOT NULL CHECK (source IN ('reservation', 'walk-in')),
  start_at     INTEGER NOT NULL,
  duration_min INTEGER NOT NULL CHECK (duration_min BETWEEN 15 AND 360),
  cleanup_min  INTEGER NOT NULL CHECK (cleanup_min BETWEEN 0 AND 120),
  block_start  INTEGER NOT NULL,
  block_end    INTEGER NOT NULL,
  status       TEXT    NOT NULL CHECK (status IN ('booked', 'arrived', 'seated', 'completed', 'cancelled', 'no_show')),
  arrived_at   INTEGER,
  seated_at    INTEGER,
  completed_at INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  CHECK (block_end = block_start + (duration_min + cleanup_min) * 60000),
  CHECK (status <> 'seated' OR seated_at IS NOT NULL),
  CHECK (status <> 'completed' OR completed_at IS NOT NULL)
);

-- Conflict lookups: active reservations of one table, by window.
CREATE INDEX IF NOT EXISTS idx_res_active_window
  ON reservations (table_id, block_start, block_end)
  WHERE status IN ('booked', 'arrived', 'seated');
CREATE INDEX IF NOT EXISTS idx_res_start ON reservations (start_at);
-- A table can physically hold at most one seated party.
CREATE UNIQUE INDEX IF NOT EXISTS uq_res_one_seated_per_table
  ON reservations (table_id) WHERE status = 'seated';

CREATE TABLE IF NOT EXISTS waitlist (
  id                    TEXT    PRIMARY KEY,
  guest_name            TEXT    NOT NULL CHECK (length(guest_name) BETWEEN 1 AND 80),
  party_size            INTEGER NOT NULL CHECK (party_size BETWEEN 1 AND 50),
  arrived_at            INTEGER NOT NULL,
  status                TEXT    NOT NULL CHECK (status IN ('waiting', 'seated', 'cancelled')),
  seated_reservation_id TEXT    UNIQUE REFERENCES reservations(id) ON DELETE RESTRICT,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL,
  CHECK ((status = 'seated') = (seated_reservation_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_waitlist_status ON waitlist (status, arrived_at);
`;

export function openDb(file: string, opts: { busyTimeoutMs?: number } = {}): DB {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // Wait up to busyTimeoutMs for another writer's lock before failing with SQLITE_BUSY (answered as HTTP 503).
  const busyTimeout = Math.max(0, Math.floor(opts.busyTimeoutMs ?? 5000));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = ${busyTimeout};
    PRAGMA synchronous = NORMAL;
  `);
  db.exec(SCHEMA);
  // Additive migration keeps existing demo reservations intact.
  const columns = db.prepare('PRAGMA table_info(reservations)').all() as { name: string }[];
  for (const name of ['guest_email', 'guest_phone', 'special_request', 'booking_reference']) {
    if (!columns.some(c => c.name === name)) db.exec(`ALTER TABLE reservations ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_reference ON reservations(booking_reference) WHERE booking_reference <> ''");
  const tableColumns = db.prepare('PRAGMA table_info(tables)').all() as { name: string }[];
  if (!tableColumns.some(c => c.name === 'floor')) db.exec("ALTER TABLE tables ADD COLUMN floor TEXT NOT NULL DEFAULT 'ground'");
  if (!tableColumns.some(c => c.name === 'enabled')) db.exec('ALTER TABLE tables ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1');
  db.exec('CREATE TABLE IF NOT EXISTS layout_migrations (id TEXT PRIMARY KEY)');
  // Run once on existing databases; later admin layout changes survive restarts.
  if (db.prepare('SELECT 1 FROM tables LIMIT 1').get() && !db.prepare("SELECT 1 FROM layout_migrations WHERE id='bookable-upper-v1'").get()) {
    writeTx(db, () => {
      const add = db.prepare("INSERT OR IGNORE INTO tables (id,capacity,zone,shape,x,y,floor,enabled,status,updated_at) VALUES (?,?,?,?,?,?,?,1,'ready',?)");
      for (const t of UPPER_TABLES) add.run(t.id,t.capacity,t.zone,t.shape,t.x,t.y,t.floor,Date.now());
      db.prepare('INSERT INTO layout_migrations VALUES (?)').run('bookable-upper-v1');
    });
  }
  return db;
}

export function dropAll(db: DB): void {
  db.exec(`
    DROP TABLE IF EXISTS waitlist;
    DROP TABLE IF EXISTS reservations;
    DROP TABLE IF EXISTS tables;
    DROP TABLE IF EXISTS settings;
  `);
  db.exec(SCHEMA);
}

/**
 * Runs fn inside BEGIN IMMEDIATE, which takes SQLite's write lock before any
 * availability check is read. Check-then-write therefore can't interleave with
 * another writer (another request, a reset script, a second server process).
 */
export function writeTx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}

/** Consistent snapshot for multi-query reads. */
export function readTx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN DEFERRED');
  try {
    return fn();
  } finally {
    if (db.isTransaction) db.exec('COMMIT');
  }
}
