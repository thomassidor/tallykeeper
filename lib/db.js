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
].map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8'));

function open(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // WAL + synchronous=NORMAL: no corruption on a crash, at worst the last few
  // events are lost on power failure, and no fsync per event.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db) {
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

module.exports = { open, migrate, tx };
