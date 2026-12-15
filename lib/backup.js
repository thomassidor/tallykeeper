'use strict';
// Consistent copies of the database, made while it runs (VACUUM INTO), so a
// file-level backup of the data directory never catches it half-written.
//
// A copy never holds a salt, a login session, an API token, a share link or
// the alert webhook: the salt has
// to be gone by the end of the day (PRIVACY.md), and a copy can be kept
// longer than that. Expired
// events are deleted from the copies when they are, by the same retention
// job, because old copies are removed after `keep` days.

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
    copy.exec("DELETE FROM salts; DELETE FROM sessions; DELETE FROM api_tokens; DELETE FROM share_links; DELETE FROM settings WHERE key LIKE 'alert%'; VACUUM;");
  } finally {
    copy.close();
  }
  fs.renameSync(tmp, file);
  return { file, bytes: fs.statSync(file).size };
}

const NAME = /^tallykeeper-(\d{4}-\d{2}-\d{2})\.db$/;

// Makes today's copy in dir if there isn't one, and deletes all but the
// newest `keep`. Returns the file made, or null.
function daily(db, dir, keep, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const file = path.join(dir, `tallykeeper-${day}.db`);
  let made = null;
  if (!fs.existsSync(file)) made = backup(db, file).file;
  const old = fs.readdirSync(dir).filter((f) => NAME.test(f)).sort().reverse().slice(keep);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return made;
}

function schedule(db, dir, keep, { everyMs = 3600e3, log = console } = {}) {
  const run = () => {
    try {
      const f = daily(db, dir, keep);
      if (f) log.log(`Backed up the database to ${f}.`);
    } catch (err) {
      log.error(`backup failed: ${err.message}`);
    }
  };
  run();
  const t = setInterval(run, everyMs);
  t.unref();
  return () => clearInterval(t);
}

module.exports = { backup, daily, schedule };
