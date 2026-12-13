'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ingest } = require('../lib/ingest');
const q = require('../lib/queries');
const { addGoal, listGoals } = require('../lib/sites');
const { period, localMidnight } = require('../lib/time');
const { runJobs } = require('../lib/retention');
const { freshDb, FIREFOX, IPHONE } = require('./helpers');

const NOW = Date.UTC(2026, 11, 13, 10); // 11:00 in Copenhagen
const TZ = 'Europe/Copenhagen';

function seed(db) {
  const hit = (ip, ua, n, u, p, ts = NOW) => ingest(JSON.stringify({ n, u, p }), { db, geo: null, ip, ua, now: ts });
  hit('10.0.0.1', FIREFOX, 'pageview', 'https://example.com/');
  hit('10.0.0.1', FIREFOX, 'pageview', 'https://example.com/pricing');
  hit('10.0.0.1', FIREFOX, 'Signup', 'https://example.com/pricing', { plan: 'pro' });
  hit('10.0.0.2', IPHONE, 'pageview', 'https://example.com/');
  hit('10.0.0.2', IPHONE, 'pageview', 'https://example.com/blog/a');
  hit('10.0.0.3', IPHONE, 'pageview', 'https://example.com/', null, NOW - 86400e3); // yesterday
}

test('summary, breakdowns, events and props', () => {
  const { db, sites } = freshDb();
  seed(db);
  const p = period('today', NOW, TZ);
  const sum = q.summary(db, sites[0].id, p.from, p.to);
  assert.deepStrictEqual(sum, { visitors: 2, pageviews: 4, events: 1 });
  const pages = q.breakdown(db, sites[0].id, p.from, p.to, 'path');
  assert.deepStrictEqual({ ...pages[0] }, { value: '/', visitors: 2, count: 2 });
  assert.deepStrictEqual(q.customEvents(db, sites[0].id, p.from, p.to).map((r) => ({ ...r })), [{ value: 'Signup', visitors: 1, count: 1 }]);
  assert.deepStrictEqual(q.eventProps(db, sites[0].id, p.from, p.to, 'Signup').map((r) => ({ ...r })), [{ key: 'plan', value: 'pro', visitors: 1, count: 1 }]);
  assert.throws(() => q.breakdown(db, sites[0].id, p.from, p.to, 'visitor; DROP TABLE events'));
});

test('goals and conversion rates', () => {
  const { db, sites } = freshDb();
  seed(db);
  addGoal(db, sites[0].id, 'event', 'Signup');
  addGoal(db, sites[0].id, 'path', '/blog/*');
  addGoal(db, sites[0].id, 'path', '/pric?ng');
  const p = period('today', NOW, TZ);
  const g = q.goals(db, sites[0].id, p.from, p.to, listGoals(db, sites[0].id), 2);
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
  const s = q.timeseries(db, sites[0].id, p);
  assert.strictEqual(s.length, 7);
  assert.strictEqual(s[6].label, '2026-12-13');
  assert.deepStrictEqual([s[5].visitors, s[5].pageviews], [1, 1]);
  assert.deepStrictEqual([s[6].visitors, s[6].pageviews], [2, 4]);
});

test('periods follow local midnight across DST', () => {
  assert.strictEqual(localMidnight(2026, 12, 13, TZ), Date.UTC(2026, 11, 12, 23));
  assert.strictEqual(localMidnight(2026, 7, 1, TZ), Date.UTC(2026, 5, 30, 22));
  const p = period('today', Date.UTC(2026, 2, 29, 12), TZ); // the spring-forward day has 23 hours
  assert.strictEqual(p.buckets.length, 23);
  assert.strictEqual(period('12mo', NOW, TZ).buckets.length, 12);
});

test('retention deletes old events and old salts', () => {
  const { db, sites } = freshDb();
  seed(db);
  db.prepare('UPDATE sites SET retention_days = 1 WHERE id = ?').run(sites[0].id);
  const r = runJobs(db, NOW + 86400e3 + 1);
  assert.strictEqual(r.events, 6);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM salts').get().n, 1);
});
