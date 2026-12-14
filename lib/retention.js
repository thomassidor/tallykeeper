'use strict';
// The jobs that keep eventkeeper from keeping too much: delete old salts and
// events past each site's retention, and expired logins.

const { rotate } = require('./visitor');

function runJobs(db, now = Date.now()) {
  const salts = rotate(db, now);
  let events = 0;
  for (const site of db.prepare('SELECT id, retention_days FROM sites').all()) {
    const cutoff = now - site.retention_days * 864e5;
    events += Number(db.prepare('DELETE FROM events WHERE site_id = ? AND ts < ?').run(site.id, cutoff).changes);
    db.prepare('DELETE FROM visits WHERE site_id = ? AND start < ?').run(site.id, cutoff);
  }
  const sessions = Number(db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now).changes);
  return { salts, events, sessions };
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
