'use strict';
// The jobs that keep tallykeeper from keeping too much: delete old salts and
// events past each site's retention, and expired logins. They also roll up
// the days that are over (lib/rollup.js).

const { rotate } = require('./visitor');
const rollup = require('./rollup');
const { flushWal } = require('./db');

function runJobs(db, now = Date.now()) {
  const salts = rotate(db, now);
  let events = 0;
  for (const site of db.prepare('SELECT id, retention_days FROM sites').all()) {
    const cutoff = now - site.retention_days * 864e5;
    events += Number(db.prepare('DELETE FROM events WHERE site_id = ? AND ts < ?').run(site.id, cutoff).changes);
    db.prepare('DELETE FROM visits WHERE site_id = ? AND start < ?').run(site.id, cutoff);
    rollup.prune(db, site.id, cutoff);
  }
  // keeperkit's sessions (lib/auth.js) end at an ISO time
  const sessions = Number(db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date(now).toISOString()).changes);
  // Roll up the days that are over, so the dashboard doesn't have to.
  const rolledUp = rollup.buildAll(db, now);
  // What was deleted is gone from the file once the write-ahead log is emptied.
  flushWal(db);
  return { salts, events, sessions, rolledUp };
}

// Runs the jobs now and then every few minutes, so yesterday's salt is gone
// within minutes of midnight (UTC).
function schedule(db, everyMs = 5 * 60e3) {
  runJobs(db);
  const t = setInterval(() => {
    try { runJobs(db); } catch (err) { console.error('retention jobs failed:', err.message); }
  }, everyMs);
  t.unref();
  return () => clearInterval(t);
}

module.exports = { runJobs, schedule };
