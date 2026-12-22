'use strict';
// Consistent copies of the database, made while it runs (VACUUM INTO), so a
// file-level backup of the data directory never catches it half-written.
//
// A copy never holds a salt, a login (name, password hash, passkeys, sessions),
// an API token, a share link or the alert webhook: the salt has to be gone by
// the end of the day (PRIVACY.md), and a copy can be kept longer than that.
// After restoring one, the server's log has a setup code for a new login.
// Expired events are gone from the copies too, because old copies are removed
// after `keep` days.

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function backup(db, file) {
  const tmp = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(tmp, { force: true });
  db.prepare('VACUUM INTO ?').run(tmp);
  const copy = new DatabaseSync(tmp);
  try {
    copy.exec("DELETE FROM salts; DELETE FROM sessions; DELETE FROM passkeys; DELETE FROM users; DELETE FROM tokens; DELETE FROM settings WHERE key LIKE 'alert%' OR key = 'auth_secret'; VACUUM;");
  } catch (err) {
    copy.close();
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  copy.close();
  fs.renameSync(tmp, file);
  return { file, bytes: fs.statSync(file).size };
}

// Puts a copy back as the database. The server must be stopped: it would go on
// writing to the old one. What was there before is kept as a backup next to the
// others, or as it is when it is too damaged to copy. Returns { sites, events, kept }.
function restore(from, dbFile) {
  const { open, VERSION } = require('./db');
  if (!fs.existsSync(from)) throw new Error(`no such file: ${from}`);
  if (path.resolve(from) === path.resolve(dbFile)) throw new Error('that is the database itself, not a copy');
  const tmp = `${dbFile}.restore`;
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, fs.readFileSync(from)); // a new file, so it is this user's own
  try {
    checkCopy(tmp, VERSION, from);
    let kept = null;
    if (fs.existsSync(dbFile)) {
      kept = path.join(path.dirname(dbFile), 'backups', 'before-restore.db');
      let old = null;
      try {
        old = new DatabaseSync(dbFile);
        // refused while a server has the database open
        old.exec('PRAGMA busy_timeout = 1000; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT');
        backup(old, kept);
      } catch (err) {
        if (/locked|busy/.test(err.message)) throw new Error('the server is running: stop it first (docker compose stop tallykeeper)');
        kept = `${dbFile}.damaged`;
        if (old) old.close();
        old = null;
        fs.copyFileSync(dbFile, kept);
      } finally {
        if (old) old.close();
      }
    }
    for (const ext of ['-wal', '-shm']) fs.rmSync(dbFile + ext, { force: true });
    fs.renameSync(tmp, dbFile);
    const db = open(dbFile);
    const count = (t) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
    const r = { sites: count('sites'), events: count('events'), kept };
    db.close();
    return r;
  } finally {
    for (const ext of ['', '-wal', '-shm', '-journal']) fs.rmSync(tmp + ext, { force: true });
  }
}

// Throws unless the file is a whole tallykeeper database that this version can read.
function checkCopy(file, newest, from) {
  let db = null, version;
  try {
    db = new DatabaseSync(file);
    version = db.prepare('PRAGMA user_version').get().user_version;
    db.prepare('SELECT COUNT(*) FROM sites').get();
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('it is damaged');
  } catch (err) {
    throw new Error(`${from} is not a tallykeeper backup (${err.message})`);
  } finally {
    if (db) db.close();
  }
  if (version > newest) throw new Error(`${from} was made by a newer version of tallykeeper: update first`);
}

const NAME = /^tallykeeper-\d{4}-\d{2}-\d{2}\.db$/;
const UNFINISHED = /^tallykeeper-\d{4}-\d{2}-\d{2}\.db\.tmp(-journal|-wal|-shm)?$/;

// Makes today's copy in dir if there isn't one, and deletes all but the
// newest `keep`. Returns the file made, or null.
function daily(db, dir, keep, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const file = path.join(dir, `tallykeeper-${day}.db`);
  // A copy that was cut short (a crash, a full disk) still holds everything.
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (UNFINISHED.test(f)) fs.rmSync(path.join(dir, f), { force: true });
  let made = null;
  if (!fs.existsSync(file)) made = backup(db, file).file;
  const old = fs.readdirSync(dir).filter((f) => NAME.test(f)).sort().reverse().slice(keep);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return made;
}

// Checks every hour whether the day's copy is made.
function schedule(db, dir, keep) {
  const run = () => {
    try {
      const f = daily(db, dir, keep);
      if (f) console.log(`Backed up the database to ${f}.`);
    } catch (err) {
      console.error(`backup failed: ${err.message}`);
    }
  };
  run();
  setInterval(run, 3600e3).unref();
}

module.exports = { backup, restore, daily, schedule };
