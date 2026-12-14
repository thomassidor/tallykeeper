'use strict';
// The numbers behind the dashboard. All of them are counts over buckets:
// there is no per-visitor view, and there can't be one.
//
// Every query takes a range r = { siteId, from, to, filters }. Filters are
// exact matches on the columns below (null matches "none"). A visit's
// referrer and UTM tags are stored on all of its events (see lib/ingest.js),
// so filtering by them selects whole visits.
//
// Most numbers come from the visits table (one row per visit, see
// migrations/003): it is a fraction of the size of events and needs no
// grouping. A visit counts in the period it started in. Only a page filter,
// and the lists that are about single events (pages, custom events, goals),
// read the events table.

const { globRegExp } = require('./redact');

const FILTERS = ['path', 'referrer', 'utm_source', 'utm_medium', 'utm_campaign', 'country', 'browser', 'os', 'device'];
const BREAKDOWNS = ['path', 'referrer', 'utm_source', 'utm_medium', 'utm_campaign', 'country', 'browser', 'os', 'device'];

// The dashboard can read the visits table unless a filter is on a column
// that changes within a visit (the page).
function byVisits(r) {
  return !Object.prototype.hasOwnProperty.call(r.filters || {}, 'path');
}

// Like scope(), for the visits table.
function visitScope(r) {
  let sql = 'site_id = ? AND start >= ? AND start < ?';
  const params = [r.siteId, r.from, r.to];
  for (const [k, v] of Object.entries(r.filters || {})) {
    if (!FILTERS.includes(k) || k === 'path') continue;
    sql += ` AND ${k} IS ?`;
    params.push(v);
  }
  return { sql, params };
}

function scope(r, alias = '') {
  const a = alias ? `${alias}.` : '';
  let sql = `${a}site_id = ? AND ${a}ts >= ? AND ${a}ts < ?`;
  const params = [r.siteId, r.from, r.to];
  for (const [k, v] of Object.entries(r.filters || {})) {
    if (!FILTERS.includes(k)) continue;
    sql += ` AND ${a}${k} IS ?`;
    params.push(v);
  }
  return { sql, params };
}

function summary(db, r) {
  if (byVisits(r)) {
    const s = visitScope(r);
    const row = db.prepare(`SELECT COUNT(DISTINCT visitor) AS visitors, COALESCE(SUM(pageviews), 0) AS pageviews,
                                   COALESCE(SUM(events - pageviews), 0) AS events, COUNT(*) AS visits,
                                   COALESCE(AVG(pageviews = 1 AND events = 1), 0) AS bounce, COALESCE(AVG(last - start), 0) AS duration,
                                   AVG(engaged) AS engaged
                            FROM visits WHERE ${s.sql}`).get(...s.params);
    return { visitors: row.visitors, pageviews: row.pageviews, events: row.events, visits: row.visits,
      bounceRate: row.bounce, visitDuration: Math.round(row.duration), engagedTime: row.engaged === null ? null : Math.round(row.engaged) };
  }
  const s = scope(r);
  const row = db.prepare(`SELECT COUNT(DISTINCT visitor) AS visitors,
                                 COALESCE(SUM(name = 'pageview'), 0) AS pageviews,
                                 COALESCE(SUM(name <> 'pageview'), 0) AS events
                          FROM events WHERE ${s.sql}`).get(...s.params);
  return { visitors: row.visitors, pageviews: row.pageviews, events: row.events, ...visits(db, r) };
}

// The visits that have at least one event in the range and filters. Their
// numbers are taken over all of their events.
function selectedVisits(r) {
  const s = scope(r);
  return {
    sql: `WITH sel AS (SELECT DISTINCT visitor, session_start FROM events WHERE ${s.sql}),
          ev AS (SELECT e.* FROM events e JOIN sel ON e.visitor = sel.visitor AND e.session_start = sel.session_start
                 WHERE e.site_id = ?)`,
    params: [...s.params, r.siteId],
  };
}

// Visits, bounce rate (visits with a single page view and nothing else) and
// average visit duration (first to last event; the last page's time is unknown).
function visits(db, r) {
  const v = selectedVisits(r);
  const row = db.prepare(`${v.sql},
      per AS (SELECT MIN(ts) AS first, MAX(ts) AS last, SUM(name = 'pageview') AS pv, COUNT(*) AS n, SUM(engaged) AS engaged
              FROM ev GROUP BY visitor, session_start)
      SELECT COUNT(*) AS visits, COALESCE(AVG(pv = 1 AND n = 1), 0) AS bounce, COALESCE(AVG(last - first), 0) AS duration,
             AVG(engaged) AS engaged
      FROM per`).get(...v.params);
  return { visits: row.visits, bounceRate: row.bounce, visitDuration: Math.round(row.duration),
    engagedTime: row.engaged === null ? null : Math.round(row.engaged) };
}

// The first ('entry') or last ('exit') page of each visit.
function visitPages(db, r, which, limit = 10) {
  if (byVisits(r)) {
    const s = visitScope(r);
    const col = which === 'exit' ? 'exit_path' : 'entry_path';
    return db.prepare(`SELECT ${col} AS value, COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors
                       FROM visits WHERE ${s.sql} AND ${col} IS NOT NULL
                       GROUP BY ${col} ORDER BY visits DESC, value LIMIT ?`).all(...s.params, limit);
  }
  const v = selectedVisits(r);
  const order = which === 'exit' ? 'DESC' : 'ASC';
  return db.prepare(`${v.sql},
      pages AS (SELECT path, visitor, ROW_NUMBER() OVER (PARTITION BY visitor, session_start ORDER BY ts ${order}, id ${order}) AS rn
                FROM ev WHERE name = 'pageview')
      SELECT path AS value, COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors
      FROM pages WHERE rn = 1 GROUP BY path ORDER BY visits DESC, value LIMIT ?`).all(...v.params, limit);
}

// Visitors and page views per bucket. Unique visitors can't be summed from
// smaller buckets, so this walks the rows once and counts in memory.
function timeseries(db, r, p) {
  if (byVisits(r)) {
    const s = visitScope(r);
    // One indexed range per bucket: SQLite plans this far better than a join.
    const stmt = db.prepare(`SELECT COUNT(DISTINCT visitor) AS visitors, COALESCE(SUM(pageviews), 0) AS pageviews
                             FROM visits WHERE ${s.sql}`);
    return p.buckets.map((b, i) => {
      const end = i + 1 < p.buckets.length ? p.buckets[i + 1].start : r.to;
      const row = stmt.get(r.siteId, Math.max(b.start, r.from), Math.min(end, r.to), ...s.params.slice(3));
      return { label: b.label, start: b.start, visitors: row.visitors, pageviews: row.pageviews };
    });
  }
  const s = scope(r);
  const starts = p.buckets.map((b) => b.start);
  const out = p.buckets.map((b) => ({ label: b.label, start: b.start, visitors: new Set(), pageviews: 0 }));
  const rows = db.prepare(`SELECT ts, hex(visitor) AS v, name = 'pageview' AS pv FROM events WHERE ${s.sql}`).iterate(...s.params);
  for (const row of rows) {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= row.ts) lo = mid; else hi = mid - 1;
    }
    out[lo].visitors.add(row.v);
    if (row.pv) out[lo].pageviews++;
  }
  return out.map((b) => ({ label: b.label, start: b.start, visitors: b.visitors.size, pageviews: b.pageviews }));
}

function breakdown(db, r, column, limit = 10) {
  if (!BREAKDOWNS.includes(column)) throw new Error(`no breakdown by ${column}`);
  if (column !== 'path' && byVisits(r)) {
    const s = visitScope(r);
    return db.prepare(`SELECT ${column} AS value, COUNT(DISTINCT visitor) AS visitors, SUM(pageviews) AS count
                       FROM visits WHERE ${s.sql} AND pageviews > 0
                       GROUP BY ${column} ORDER BY visitors DESC, count DESC, value LIMIT ?`).all(...s.params, limit);
  }
  const s = scope(r);
  // Pages also get their average time in use and scroll depth, over the page
  // views that reported them.
  const extra = column === 'path' ? ', AVG(engaged) AS time, AVG(scroll) AS scroll' : '';
  return db.prepare(`SELECT ${column} AS value, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS count${extra}
                     FROM events WHERE ${s.sql} AND name = 'pageview'
                     GROUP BY ${column} ORDER BY visitors DESC, count DESC, value LIMIT ?`).all(...s.params, limit);
}

function customEvents(db, r, limit = 20) {
  const s = scope(r);
  return db.prepare(`SELECT name AS value, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS count
                     FROM events WHERE ${s.sql} AND name <> 'pageview'
                     GROUP BY name ORDER BY count DESC, name LIMIT ?`).all(...s.params, limit);
}

function eventProps(db, r, name, limit = 20) {
  const s = scope(r, 'e');
  return db.prepare(`SELECT j.key AS key, CAST(j.value AS TEXT) AS value,
                            COUNT(DISTINCT e.visitor) AS visitors, COUNT(*) AS count
                     FROM events e, json_each(e.props) j
                     WHERE ${s.sql} AND e.name = ? AND e.props IS NOT NULL
                     GROUP BY j.key, j.value ORDER BY count DESC, key, value LIMIT ?`).all(...s.params, name, limit);
}

// '/blog/*' style patterns to a GLOB with every other special char escaped.
function pathGlob(match) {
  return match.replace(/[[\]?]/g, (c) => `[${c}]`);
}

function goals(db, r, goalList, totalVisitors) {
  const s = scope(r);
  return goalList.map((g) => {
    const row = g.kind === 'event'
      ? db.prepare(`SELECT COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS count FROM events
                    WHERE ${s.sql} AND name = ?`).get(...s.params, g.match)
      : db.prepare(`SELECT COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS count FROM events
                    WHERE ${s.sql} AND name = 'pageview' AND path GLOB ?`).get(...s.params, pathGlob(g.match));
    return { ...g, visitors: row.visitors, count: row.count, rate: totalVisitors ? row.visitors / totalVisitors : 0 };
  });
}

// How many visitors went through a funnel's steps in order, within one visit
// (other events may come in between). A visitor counts once, at the furthest
// step any of their visits reached. A page filter doesn't apply: the steps
// are pages themselves.
function funnel(db, r, f) {
  const { path: _ignored, ...filters } = r.filters || {};
  const s = scope({ ...r, filters });
  const events = f.steps.filter((x) => x.kind === 'event').map((x) => x.match);
  const paths = f.steps.filter((x) => x.kind === 'path').map((x) => x.match);
  const any = [];
  const params = [];
  if (events.length) { any.push(`name IN (${events.map(() => '?').join(', ')})`); params.push(...events); }
  if (paths.length) { any.push(`(name = 'pageview' AND (${paths.map(() => 'path GLOB ?').join(' OR ')}))`); params.push(...paths.map(pathGlob)); }
  const tests = f.steps.map((x) => {
    if (x.kind === 'event') return (row) => row.name === x.match;
    const re = globRegExp(x.match);
    return (row) => row.name === 'pageview' && row.path != null && re.test(row.path);
  });
  const best = new Map(); // visitor -> furthest step reached (1-based)
  let key = null;
  let step = 0;
  const rows = db.prepare(`SELECT hex(visitor) AS v, session_start AS st, name, path FROM events
                           WHERE ${s.sql} AND (${any.join(' OR ')}) ORDER BY visitor, session_start, ts, id`).iterate(...s.params, ...params);
  for (const row of rows) {
    const k = `${row.v}:${row.st}`;
    if (k !== key) { key = k; step = 0; }
    if (step < tests.length && tests[step](row)) {
      step++;
      if (step > (best.get(row.v) || 0)) best.set(row.v, step);
    }
  }
  const counts = f.steps.map(() => 0);
  for (const n of best.values()) for (let i = 0; i < n; i++) counts[i]++;
  return f.steps.map((x, i) => ({ ...x, visitors: counts[i], rate: counts[0] ? counts[i] / counts[0] : 0,
    dropoff: i && counts[i - 1] ? 1 - counts[i] / counts[i - 1] : 0 }));
}

// Visitors with an event in the last few minutes. A visitor hash lasts a day,
// so only today's visits need looking at.
const LIVE_WINDOW = 5 * 60e3;
function live(db, siteId, now) {
  return db.prepare(`SELECT COUNT(DISTINCT visitor) AS n FROM visits
                     WHERE site_id = ? AND start >= ? AND last >= ?`).get(siteId, now - 864e5, now - LIVE_WINDOW).n;
}

// Filters from a query string: ?f.referrer=github.com&f.country= (empty = none).
function parseFilters(searchParams) {
  const out = {};
  for (const k of FILTERS) {
    const v = searchParams.get(`f.${k}`);
    if (v !== null) out[k] = v === '' ? null : v.slice(0, 512);
  }
  return out;
}

module.exports = { LIVE_WINDOW, live, FILTERS, BREAKDOWNS, scope, visitScope, byVisits, summary, visits, visitPages, timeseries, breakdown, customEvents, eventProps, goals, funnel, pathGlob, parseFilters };
