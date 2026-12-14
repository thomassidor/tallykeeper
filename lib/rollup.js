'use strict';
// Daily rollups: per site and UTC day, the dashboard's totals and lists,
// counted once so long periods don't regroup every visit each time.
//
// They are exact. A visitor hash only lives for one UTC day (lib/visitor.js),
// so the unique visitors of several days are the sum of each day's, and a
// visit never spans two days. A range is split into whole UTC days, read from
// here, and the hours at either end, read from the visits and events tables.
//
// Only days that are over are rolled up: nothing can be added to them later,
// because events are stored at the time they arrive and engagement only finds
// page views of the same day's visitor hash. Rollups are deleted with their
// site, and with the events when retention deletes those. A migration that
// changes stored events must clear them (DELETE FROM rollup_days).
//
// They hold counts only, like the dashboard: no visitor hashes.

const DAY = 864e5;
const floorDay = (t) => Math.floor(t / DAY) * DAY;
const ceilDay = (t) => Math.ceil(t / DAY) * DAY;

// The lists taken from the visits table: a value per visit.
const VISIT_LISTS = ['referrer', 'utm_source', 'utm_medium', 'utm_campaign', 'country', 'browser', 'os', 'device'];

// Splits [from, to) into the whole days that are over, and the rest at
// either end: { head: [from, a], days: [a, b], tail: [b, to] }, or null when
// no whole day that is over fits.
function split(from, to, now) {
  const a = ceilDay(from);
  const b = Math.min(floorDay(to), floorDay(now));
  if (b <= a) return null;
  return { head: [from, a], days: [a, b], tail: [b, to] };
}

function buildDay(db, siteId, day) {
  const end = day + DAY;
  const t = db.prepare(`SELECT COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS visits, COALESCE(SUM(pageviews), 0) AS pageviews,
                               COALESCE(SUM(events - pageviews), 0) AS events, COALESCE(SUM(pageviews = 1 AND events = 1), 0) AS bounces,
                               COALESCE(SUM(last - start), 0) AS duration, COALESCE(SUM(engaged), 0) AS engaged, COUNT(engaged) AS engaged_visits
                        FROM visits WHERE site_id = ? AND start >= ? AND start < ?`).get(siteId, day, end);
  db.prepare(`INSERT INTO rollup_totals (site_id, day, visitors, visits, pageviews, events, bounces, duration, engaged, engaged_visits)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(siteId, day, t.visitors, t.visits, t.pageviews, t.events, t.bounces, t.duration, t.engaged, t.engaged_visits);
  if (!t.visits) return;
  const ins = db.prepare(`INSERT INTO rollup_lists (site_id, day, list, value, visitors, visits, count, engaged, engaged_n, scroll, scroll_n)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const col of VISIT_LISTS) {
    for (const r of db.prepare(`SELECT ${col} AS value, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS visits, SUM(pageviews) AS count
                                FROM visits WHERE site_id = ? AND start >= ? AND start < ? AND pageviews > 0 GROUP BY ${col}`).iterate(siteId, day, end)) {
      ins.run(siteId, day, col, r.value, r.visitors, r.visits, r.count, null, null, null, null);
    }
  }
  for (const [list, col] of [['entry', 'entry_path'], ['exit', 'exit_path']]) {
    for (const r of db.prepare(`SELECT ${col} AS value, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS visits
                                FROM visits WHERE site_id = ? AND start >= ? AND start < ? AND ${col} IS NOT NULL GROUP BY ${col}`).iterate(siteId, day, end)) {
      ins.run(siteId, day, list, r.value, r.visitors, r.visits, r.visits, null, null, null, null);
    }
  }
  for (const r of db.prepare(`SELECT path AS value, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS count,
                                     SUM(engaged) AS es, COUNT(engaged) AS en, SUM(scroll) AS ss, COUNT(scroll) AS sn
                              FROM events WHERE site_id = ? AND ts >= ? AND ts < ? AND name = 'pageview' GROUP BY path`).iterate(siteId, day, end)) {
    ins.run(siteId, day, 'path', r.value, r.visitors, null, r.count, r.es, r.en, r.ss, r.sn);
  }
}

// Makes sure every day in [a, b) is rolled up, newest first, building at
// most max days. Returns how many it built.
function ensure(db, siteId, a, b, max = Infinity) {
  const have = db.prepare('SELECT COUNT(*) AS n FROM rollup_days WHERE site_id = ? AND day >= ? AND day < ?').get(siteId, a, b).n;
  if (have === Math.round((b - a) / DAY)) return 0;
  const done = new Set(db.prepare('SELECT day FROM rollup_days WHERE site_id = ? AND day >= ? AND day < ?').all(siteId, a, b).map((r) => r.day));
  let built = 0;
  for (let day = b - DAY; day >= a && built < max; day -= DAY) {
    if (done.has(day)) continue;
    db.exec('BEGIN');
    try {
      buildDay(db, siteId, day);
      db.prepare('INSERT INTO rollup_days (site_id, day) VALUES (?, ?)').run(siteId, day);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    built++;
  }
  return built;
}

// The totals of days [a, b), summed.
function totals(db, siteId, a, b) {
  return db.prepare(`SELECT COALESCE(SUM(visitors), 0) AS visitors, COALESCE(SUM(visits), 0) AS visits, COALESCE(SUM(pageviews), 0) AS pageviews,
                            COALESCE(SUM(events), 0) AS events, COALESCE(SUM(bounces), 0) AS bounces, COALESCE(SUM(duration), 0) AS duration,
                            COALESCE(SUM(engaged), 0) AS engaged, COALESCE(SUM(engaged_visits), 0) AS engaged_visits
                     FROM rollup_totals WHERE site_id = ? AND day >= ? AND day < ?`).get(siteId, a, b);
}

// One list over days [a, b), one row per value, summed.
function list(db, siteId, name, a, b) {
  return db.prepare(`SELECT value, SUM(visitors) AS visitors, SUM(visits) AS visits, SUM(count) AS count,
                            SUM(engaged) AS es, SUM(engaged_n) AS en, SUM(scroll) AS ss, SUM(scroll_n) AS sn
                     FROM rollup_lists WHERE site_id = ? AND list = ? AND day >= ? AND day < ? GROUP BY value`).all(siteId, name, a, b);
}

// Builds the days that are over for every site, from each site's first
// visit, newest first (run by the retention jobs, so the dashboard rarely
// has to). At most max days per site per run, so a large history is rolled
// up a little at a time instead of blocking the server; a period that needs
// a day not built yet builds it when it is shown.
function buildAll(db, now = Date.now(), max = 31) {
  let built = 0;
  for (const s of db.prepare('SELECT id FROM sites').all()) {
    const first = db.prepare('SELECT MIN(start) AS t FROM visits WHERE site_id = ?').get(s.id).t;
    if (first === null) continue;
    const a = floorDay(first);
    const b = floorDay(now);
    if (b > a) built += ensure(db, s.id, a, b, max);
  }
  return built;
}

// Drops the rollups of every day that starts before cutoff: retention is
// deleting their events, and a day it cuts through is rebuilt when needed.
function prune(db, siteId, cutoff) {
  const day = floorDay(cutoff) + DAY;
  for (const t of ['rollup_days', 'rollup_totals', 'rollup_lists']) db.prepare(`DELETE FROM ${t} WHERE site_id = ? AND day < ?`).run(siteId, day);
}

module.exports = { DAY, VISIT_LISTS, split, buildDay, ensure, totals, list, buildAll, prune };
