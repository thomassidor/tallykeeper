'use strict';
// Opens the SQLite database (Node's built-in node:sqlite) and migrates it.

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// Each entry moves the schema one version up. Never edit a shipped entry:
// add a new one.
const MIGRATIONS = [
  'schema.sql',
  'migrations/002-visits.sql',
  'migrations/003-visits-table.sql',
  'migrations/004-trailing-slash.sql',
  'migrations/005-tk-keys.sql',
  'migrations/006-redact.sql',
  'migrations/007-engagement.sql',
  'migrations/008-funnels.sql',
  'migrations/009-api-tokens.sql',
  'migrations/010-annotations.sql',
  'migrations/011-rollups.sql',
  'migrations/012-alerts.sql',
  'migrations/013-share-links.sql',
  'migrations/014-passkeys.sql',
  'migrations/015-settings.sql',
  'migrations/016-live-feeds.sql',
  'migrations/017-keeperkit.sql',
  'migrations/018-redact-inside.sql',
].map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8'));

// Before the rename to tallykeeper, the database was eventkeeper.db. Moves
// it (with its WAL files) to the new name once, so no data is left behind.
const OLD_NAME = 'eventkeeper.db';
function adoptOldFile(file) {
  const old = path.join(path.dirname(file), OLD_NAME);
  if (path.basename(file) === OLD_NAME || fs.existsSync(file) || !fs.existsSync(old)) return false;
  for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(old + ext)) fs.renameSync(old + ext, file + ext);
  return true;
}

function open(file) {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (adoptOldFile(file)) console.log(`Moved ${OLD_NAME} to ${path.basename(file)}.`);
  }
  const db = new DatabaseSync(file);
  // WAL + synchronous=NORMAL: no corruption on a crash, at worst the last few
  // events are lost on power failure, and no fsync per event.
  // secure_delete: what is deleted (a salt above all) is overwritten, not left
  // in the file's free pages.
  db.exec('PRAGMA busy_timeout = 5000;');
  attachSalts(db, file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
  const before = db.prepare('PRAGMA user_version').get().user_version;
  migrate(db);
  moveSalts(db);
  if (before > 0 && before < SECURE_DELETE_VERSION) {
    try {
      db.exec('VACUUM');
      flushWal(db);
    } catch (err) {
      console.error(`could not clean up the database file (run VACUUM on it when you can): ${err.message}`);
    }
  }
  return db;
}

// The daily salt lives in a file of its own next to the database
// (tallykeeper-salt.db), so that a copy of the database, however it is made,
// never holds the salt its visitor hashes were made with.
function attachSalts(db, file) {
  db.prepare('ATTACH DATABASE ? AS salt').run(file === ':memory:' ? file : `${file.replace(/\.db$/, '')}-salt.db`);
  db.exec('PRAGMA salt.journal_mode = WAL; CREATE TABLE IF NOT EXISTS salt.salts (day TEXT PRIMARY KEY, salt BLOB NOT NULL)');
}

// Before 0.12.0 the salts were in the database itself. Its table stays, empty:
// an older version started on this database goes on working.
function moveSalts(db) {
  if (!db.prepare('SELECT 1 FROM main.salts LIMIT 1').get()) return;
  db.exec('INSERT OR IGNORE INTO salt.salts SELECT day, salt FROM main.salts; DELETE FROM main.salts');
  flushWal(db);
}

// Databases from before this version may still hold deleted salts in free
// pages; they are rewritten once.
const SECURE_DELETE_VERSION = 18;

// Moves the write-ahead log into the database and empties it. Until then the
// log keeps old versions of pages, deleted salts included.
function flushWal(db) {
  db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
}

// SQL functions the migrations use to run code that lives in lib/.
function registerFunctions(db) {
  const r = require('./redact');
  const opts = { deterministic: true };
  db.function('tk_redact_path', opts, (p) => (p == null ? null : r.redactPath(p)));
  db.function('tk_redact_text', opts, (t) => (t == null ? null : r.redactText(t)));
  db.function('tk_redact_value', opts, (v) => (v == null ? null : r.redactValue(v)));
  db.function('tk_b64u', opts, (t) => (t == null ? null : Buffer.from(String(t)).toString('base64url')));
  db.function('tk_iso', opts, (ms) => (ms == null ? null : new Date(Number(ms)).toISOString()));
  db.function('tk_redact_props', opts, (json) => {
    if (json == null) return null;
    try { return JSON.stringify(r.redactProps(JSON.parse(json))); } catch { return null; }
  });
}

function migrate(db) {
  registerFunctions(db);
  const { user_version: current } = db.prepare('PRAGMA user_version').get();
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

// Runs fn inside a transaction.
function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { open, migrate, flushWal, tx, VERSION: MIGRATIONS.length };
