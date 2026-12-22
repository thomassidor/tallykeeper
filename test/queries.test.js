'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ingest } = require('../lib/ingest');
const q = require('../lib/queries');
const { addGoal, listGoals } = require('../lib/sites');
const { period, localMidnight, customPeriod } = require('../lib/time');
const { runJobs } = require('../lib/retention');
const { freshDb, FIREFOX, IPHONE } = require('./helpers');

const NOW = Date.UTC(2026, 11, 13, 10); // 11:00 in Copenhagen
const TZ = 'Europe/Copenhagen';
const plain = (rows) => rows.map((r) => ({ ...r }));

function hit(db, ip, ua, n, u, { p, r, ts = NOW } = {}) {
  return ingest(JSON.stringify({ n, u, p, r }), { db, geo: null, ip, ua, now: ts });
}

function seed(db) {
  // Visitor 1: a visit of two page views and a signup, from news.ycombinator.com.
  hit(db, '10.0.0.1', FIREFOX, 'pageview', 'https://example.com/', { r: 'https://news.ycombinator.com/' });
  hit(db, '10.0.0.1', FIREFOX, 'pageview', 'https://example.com/pricing', { ts: NOW + 60e3 });
  hit(db, '10.0.0.1', FIREFOX, 'Signup', 'https://example.com/pricing', { p: { plan: 'pro' }, ts: NOW + 90e3 });
  // Visitor 2: one visit of two page views, then a bounce an hour later.
  hit(db, '10.0.0.2', IPHONE, 'pageview', 'https://example.com/');
  hit(db, '10.0.0.2', IPHONE, 'pageview', 'https://example.com/blog/a', { ts: NOW + 30e3 });
  hit(db, '10.0.0.2', IPHONE, 'pageview', 'https://example.com/blog/b', { ts: NOW + 3600e3 });
  // Visitor 3: yesterday.
  hit(db, '10.0.0.3', IPHONE, 'pageview', 'https://example.com/', { ts: NOW - 86400e3 });
}

const today = (site, filters = {}) => {
  const p = period('today', NOW, TZ);
  return { siteId: site.id, from: p.from, to: p.to, filters };
};

test('summary, visits, bounce rate and duration', () => {
  const { db, sites } = freshDb();
  seed(db);
  const sum = q.summary(db, today(sites[0]));
  assert.deepStrictEqual(sum, { visitors: 2, pageviews: 5, events: 1, visits: 3, bounceRate: 1 / 3, visitDuration: Math.round((90e3 + 30e3 + 0) / 3), engagedTime: null });
});

test('a visit keeps its landing referrer, and filters select whole visits', () => {
  const { db, sites } = freshDb();
  seed(db);
  const refs = db.prepare("SELECT referrer FROM events WHERE ts BETWEEN ? AND ?").all(NOW, NOW + 90e3);
  assert.ok(refs.length >= 3);
  const hn = q.summary(db, today(sites[0], { referrer: 'news.ycombinator.com' }));
  assert.deepStrictEqual([hn.visitors, hn.pageviews, hn.events, hn.visits], [1, 2, 1, 1]);
  const direct = q.summary(db, today(sites[0], { referrer: null }));
  assert.deepStrictEqual([direct.visitors, direct.visits], [1, 2]);
  const mobile = q.breakdown(db, today(sites[0], { device: 'Mobile' }), 'path');
  assert.deepStrictEqual(mobile.map((r) => r.value).sort(), ['/', '/blog/a', '/blog/b']);
});

test('ingest keeps the visits table the same as rebuilding it from events', () => {
  const { db } = freshDb();
  seed(db);
  const cols = 'site_id, hex(visitor) AS v, start, last, pageviews, events, entry_path, exit_path, referrer, browser, os, device, country';
  const read = () => db.prepare(`SELECT ${cols} FROM visits ORDER BY start, v`).all().map((r) => ({ ...r }));
  const live = read();
  assert.strictEqual(live.length, 4);
  db.exec('DELETE FROM visits');
  const sql = fs.readFileSync(path.join(__dirname, '..', 'lib', 'migrations', '003-visits-table.sql'), 'utf8');
  db.exec(sql.slice(sql.indexOf('INSERT INTO visits')));
  assert.deepStrictEqual(read(), live);
});

test('a page filter gives the same totals as the visits table', () => {
  const { db, sites } = freshDb();
  seed(db);
  // The one visit from HN views '/', so adding a '/' filter (which reads the
  // events table) must give the same visit numbers as the visits table.
  const v = q.summary(db, today(sites[0], { referrer: 'news.ycombinator.com' }));
  const e = q.summary(db, today(sites[0], { referrer: 'news.ycombinator.com', path: '/' }));
  assert.deepStrictEqual([v.visitors, v.visits, v.bounceRate, v.visitDuration], [e.visitors, e.visits, e.bounceRate, e.visitDuration]);
});

test('entry and exit pages', () => {
  const { db, sites } = freshDb();
  seed(db);
  assert.deepStrictEqual(plain(q.visitPages(db, today(sites[0]), 'entry')),
    [{ value: '/', visits: 2, visitors: 2 }, { value: '/blog/b', visits: 1, visitors: 1 }]);
  const exits = plain(q.visitPages(db, today(sites[0]), 'exit')).map((r) => r.value).sort();
  assert.deepStrictEqual(exits, ['/blog/a', '/blog/b', '/pricing']);
  // A page filter keeps whole visits: the visits that included /pricing entered on /.
  assert.deepStrictEqual(plain(q.visitPages(db, today(sites[0], { path: '/pricing' }), 'entry')), [{ value: '/', visits: 1, visitors: 1 }]);
});

test('breakdowns, events and props', () => {
  const { db, sites } = freshDb();
  seed(db);
  const r = today(sites[0]);
  assert.deepStrictEqual({ ...q.breakdown(db, r, 'path')[0] }, { value: '/', visitors: 2, count: 2, time: null, scroll: null });
  assert.deepStrictEqual(plain(q.customEvents(db, r)), [{ value: 'Signup', visitors: 1, count: 1 }]);
  assert.deepStrictEqual(plain(q.eventProps(db, r, 'Signup')), [{ key: 'plan', value: 'pro', visitors: 1, count: 1 }]);
  assert.throws(() => q.breakdown(db, r, 'visitor; DROP TABLE events'));
});

test('unknown filter keys are ignored, not put in SQL', () => {
  const s = q.scope({ siteId: 1, from: 0, to: 1, filters: { 'x; DROP TABLE events': 'y', country: 'DK' } });
  assert.ok(!s.sql.includes('DROP'));
  assert.deepStrictEqual(s.params, [1, 0, 1, 'DK']);
  const f = q.parseFilters(new URLSearchParams('f.referrer=&f.country=DK&f.evil=1&period=7d'));
  assert.deepStrictEqual(f, { referrer: null, country: 'DK' });
});

test('goals and conversion rates', () => {
  const { db, sites } = freshDb();
  seed(db);
  addGoal(db, sites[0].id, 'event', 'Signup');
  addGoal(db, sites[0].id, 'path', '/blog/*');
  addGoal(db, sites[0].id, 'path', '/pric?ng');
  const g = q.goals(db, today(sites[0]), listGoals(db, sites[0].id), 2);
  const by = Object.fromEntries(g.map((x) => [x.match, x]));
  assert.strictEqual(by.Signup.visitors, 1);
  assert.strictEqual(by.Signup.rate, 0.5);
  assert.strictEqual(by['/blog/*'].visitors, 1);
  assert.strictEqual(by['/pric?ng'].visitors, 0, '? is literal, only * is a wildcard');
});

test('timeseries buckets by local day and counts uniques per bucket', () => {
  const { db, sites } = freshDb();
  seed(db);
  const p = period('7d', NOW, TZ);
  const s = q.timeseries(db, { siteId: sites[0].id, from: p.from, to: p.to }, p);
  assert.strictEqual(s.length, 7);
  assert.strictEqual(s[6].label, '2026-12-13');
  assert.deepStrictEqual([s[5].visitors, s[5].pageviews], [1, 1]);
  assert.deepStrictEqual([s[6].visitors, s[6].pageviews], [2, 5]);
});

test('periods follow local midnight across DST', () => {
  assert.strictEqual(localMidnight(2026, 12, 13, TZ), Date.UTC(2026, 11, 12, 23));
  assert.strictEqual(localMidnight(2026, 7, 1, TZ), Date.UTC(2026, 5, 30, 22));
  const p = period('today', Date.UTC(2026, 2, 29, 12), TZ); // the spring-forward day has 23 hours
  assert.strictEqual(p.buckets.length, 23);
  assert.strictEqual(period('12mo', NOW, TZ).buckets.length, 12);
});

test('custom ranges: by day, by month, and bad input falls back', () => {
  const c = period('custom', NOW, TZ, { from: '2026-11-01', to: '2026-11-30' });
  assert.strictEqual(c.name, 'custom');
  assert.strictEqual(c.buckets.length, 30);
  assert.strictEqual(c.from, localMidnight(2026, 11, 1, TZ));
  assert.strictEqual(c.to, localMidnight(2026, 12, 1, TZ));
  const long = customPeriod('2026-01-15', '2026-12-13', TZ);
  assert.strictEqual(long.bucket, 'month');
  assert.deepStrictEqual([long.buckets[0].label, long.buckets.at(-1).label, long.buckets.length], ['2026-01', '2026-12', 12]);
  assert.strictEqual(long.buckets[0].start, long.from);
  assert.strictEqual(customPeriod('2026-12-13', '2026-12-01', TZ), null);
  assert.strictEqual(customPeriod('nope', '2026-12-01', TZ), null);
  assert.strictEqual(period('custom', NOW, TZ, { from: 'x', to: 'y' }).name, '30d');
});

test('retention deletes old events and old salts', () => {
  const { db, sites } = freshDb();
  seed(db);
  db.prepare('UPDATE sites SET retention_days = 1 WHERE id = ?').run(sites[0].id);
  const r = runJobs(db, NOW + 86400e3 + 3600e3 + 1);
  assert.strictEqual(r.events, 7);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM salt.salts').get().n, 1);
});

test('live visitors: an event in the last 5 minutes', () => {
  const { db, sites } = freshDb();
  seed(db);
  // At NOW + 61 min, visitor 2's last event (NOW + 60 min) is a minute old;
  // visitor 1's (NOW + 90 s) is long gone.
  assert.strictEqual(q.live(db, sites[0].id, NOW + 3660e3), 1);
  assert.strictEqual(q.live(db, sites[0].id, NOW + 3600e3 + q.LIVE_WINDOW + 1), 0);
  assert.strictEqual(q.live(db, sites[0].id, NOW + 60e3), 2);
});

test('engagement is added to the page view and its visit, and averaged per visit and per page', () => {
  const { db, sites } = freshDb();
  seed(db);
  const r = today(sites[0]);
  const engage = (ip, ua, u, e, s, ts) => hit2(db, ip, ua, { n: 'engagement', u, e, s }, ts);
  assert.strictEqual(engage('10.0.0.1', FIREFOX, 'https://example.com/', 20e3, 50, NOW + 59e3), true);
  assert.strictEqual(engage('10.0.0.1', FIREFOX, 'https://example.com/', 10e3, 30, NOW + 200e3), true, 'reports add up, scroll keeps its max');
  assert.strictEqual(engage('10.0.0.2', IPHONE, 'https://example.com/blog/b', 5e3, 100, NOW + 3700e3), true);
  assert.strictEqual(engage('10.0.0.2', IPHONE, 'https://example.com/never-seen', 5e3, 100, NOW + 3700e3), false, 'no page view to add it to');
  assert.strictEqual(engage('10.0.0.2', IPHONE, 'https://example.com/', 99 * 60e3, 999, NOW + 3700e3), true, 'clamped');
  const row = db.prepare("SELECT engaged, scroll FROM events WHERE path = '/' AND name = 'pageview' AND ts = ? ORDER BY id LIMIT 1").get(NOW);
  assert.deepStrictEqual({ ...row }, { engaged: 30e3, scroll: 50 });
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 7, 'engagement adds no events');
  const sum = q.summary(db, r);
  // Visits with reports: visitor 1 (30s), visitor 2's first visit (30 min, clamped), and the bounce (5s).
  assert.strictEqual(sum.engagedTime, Math.round((30e3 + 30 * 60e3 + 5e3) / 3));
  assert.strictEqual(q.summary(db, today(sites[0], { path: '/' })).engagedTime, Math.round((30e3 + 30 * 60e3) / 2), 'the page-filter path agrees');
  const home = q.breakdown(db, r, 'path').find((x) => x.value === '/');
  assert.deepStrictEqual([home.time, home.scroll], [(30e3 + 30 * 60e3) / 2, (50 + 100) / 2]);
});

function hit2(db, ip, ua, body, ts) {
  return ingest(JSON.stringify(body), { db, geo: null, ip, ua, now: ts });
}

test('funnels count visitors who took the steps in order within one visit', () => {
  const { db, sites } = freshDb();
  seed(db);
  // Visitor 4: pricing, then home: the wrong order.
  hit(db, '10.0.0.4', FIREFOX, 'pageview', 'https://example.com/pricing');
  hit(db, '10.0.0.4', FIREFOX, 'pageview', 'https://example.com/', { ts: NOW + 10e3 });
  const r = today(sites[0]);
  const steps = (lines) => ({ name: 'f', steps: require('../lib/sites').parseSteps(lines) });
  const f = q.funnel(db, r, steps('/\n/pricing\nSignup'));
  assert.deepStrictEqual(f.map((x) => x.visitors), [3, 1, 1]);
  assert.deepStrictEqual(f.map((x) => Math.round(x.rate * 100)), [100, 33, 33]);
  assert.strictEqual(Math.round(f[1].dropoff * 100), 67);
  // Wildcards, and a visit doesn't carry over into the next one: visitor 2's
  // /blog/b is in a later visit than their /.
  assert.deepStrictEqual(q.funnel(db, r, steps('/\n/blog/*')).map((x) => x.visitors), [3, 1]);
  assert.deepStrictEqual(q.funnel(db, r, steps('/blog/a\n/blog/b')).map((x) => x.visitors), [1, 0]);
  // Filters apply, except a page filter.
  assert.deepStrictEqual(q.funnel(db, today(sites[0], { device: 'Mobile' }), steps('/\n/blog/*')).map((x) => x.visitors), [1, 1]);
  assert.deepStrictEqual(q.funnel(db, today(sites[0], { path: '/blog/a' }), steps('/\n/pricing')).map((x) => x.visitors), [3, 1]);
  assert.throws(() => steps('/only-one'), /at least 2 steps/);
});

test('the period before has as many whole days, also when a clock change makes one longer', () => {
  const { period, localMidnight, localParts } = require('../lib/time');
  const tz = 'Europe/Copenhagen';
  const at = (s) => Date.parse(s);
  const today = period('today', at('2026-10-25T12:00Z'), tz); // 25 hours long
  assert.strictEqual(today.to - today.from, 25 * 3600e3);
  assert.strictEqual(today.prevFrom, localMidnight(2026, 10, 24, tz));
  const week = period('7d', at('2026-03-30T12:00Z'), tz);
  assert.strictEqual(week.prevFrom, localMidnight(2026, 3, 17, tz));
  assert.strictEqual(period('custom', 0, tz, { from: '2026-03-29', to: '2026-03-29' }).prevFrom, localMidnight(2026, 3, 28, tz));
  // Where clocks change at midnight, the day starts at 01:00 and still holds its first minutes.
  for (const [zone, y, m, d, now] of [['America/Santiago', 2026, 9, 6, '2026-09-06T04:10Z'], ['Asia/Beirut', 2026, 3, 29, '2026-03-28T22:10Z']]) {
    const t = localMidnight(y, m, d, zone);
    assert.deepStrictEqual(localParts(t, zone), { y, m, d, h: 1, min: 0, s: 0 }, zone);
    assert.strictEqual(localParts(t - 1, zone).d, new Date(Date.UTC(y, m - 1, d - 1)).getUTCDate(), zone);
    for (const n of [at(now), t - 60e3]) { const p = period('today', n, zone); assert.ok(n >= p.from && n < p.to, zone); }
  }
  assert.strictEqual(period('constructor', at('2026-10-25T12:00Z'), tz).name, '30d', 'not a period');
});

test('true and false properties show as such, apart from 1 and 0', () => {
  const { ingest } = require('../lib/ingest');
  const { freshDb, FIREFOX } = require('./helpers');
  const { db, sites: [site] } = freshDb();
  const now = Date.UTC(2026, 11, 13, 10);
  for (const on of [true, true, 1, false]) ingest(JSON.stringify({ n: 'Flag', path: '/', p: { on } }), { db, geo: null, ip: '10.0.0.1', ua: FIREFOX, now, site });
  const rows = require('../lib/queries').eventProps(db, { siteId: site.id, from: now - 1, to: now + 1, filters: {} }, 'Flag');
  assert.deepStrictEqual(rows.map((r) => [r.value, r.count]), [['true', 2], ['1', 1], ['false', 1]]);
});
