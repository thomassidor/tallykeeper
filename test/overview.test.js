'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ingest } = require('../lib/ingest');
const { overview, median } = require('../lib/overview');
const { addGoal } = require('../lib/sites');
const { sitesPage } = require('../lib/dashboard/views');
const { freshDb, FIREFOX } = require('./helpers');

const NOW = Date.UTC(2026, 11, 13, 10); // 11:00 in Copenhagen
const TZ = 'Europe/Copenhagen';
const DAY = 864e5;

let ipN = 0;
function visit(db, domain, { ts = NOW, r, path = '/', n = 'pageview', p } = {}) {
  ipN++;
  const ip = `10.${(ipN >> 16) & 255}.${(ipN >> 8) & 255}.${ipN & 255}`;
  return ingest(JSON.stringify({ n, u: `https://${domain}${path}`, r, p }), { db, geo: null, ip, ua: FIREFOX, now: ts });
}

const ov = (db, sites, periodName = '7d', now = NOW) => overview(db, sites, { periodName, now, tz: TZ });

test('median', () => {
  assert.strictEqual(median([]), 0);
  assert.strictEqual(median([3, 1, 2]), 2);
  assert.strictEqual(median([4, 1, 3, 2]), 2.5);
});

test('totals add up the sites, with the period before for the deltas', () => {
  const { db, sites } = freshDb(['a.test', 'b.test']);
  for (let i = 0; i < 3; i++) visit(db, 'a.test');
  visit(db, 'b.test', { path: '/x' });
  visit(db, 'a.test', { ts: NOW - 8 * DAY }); // in the 7 days before
  addGoal(db, sites[1].id, 'path', '/x');
  const o = ov(db, sites);
  assert.strictEqual(o.period.name, '7d');
  assert.deepStrictEqual(ov(db, [sites[1], sites[0]]).sites.map((s) => s.site.domain), ['a.test', 'b.test'], 'busiest first');
  assert.deepStrictEqual(o.totals, { visitors: 4, visits: 4, pageviews: 4, goals: 1 });
  assert.deepStrictEqual(o.prevTotals, { visitors: 1, visits: 1, pageviews: 1, goals: 0 });
  assert.strictEqual(o.live, 4);
  const [a, b] = o.sites;
  assert.strictEqual(a.goals, null, 'no goals on a.test');
  assert.strictEqual(b.goals, 1);
  assert.strictEqual(a.spark.length, 7);
  assert.strictEqual(a.spark[6], 3);
  assert.strictEqual(b.topPage, '/x');
  assert.strictEqual(b.topRef, null, 'direct');
});

test('only the start page periods are allowed', () => {
  const { db, sites } = freshDb();
  assert.strictEqual(ov(db, sites, '12mo').period.name, '7d');
  assert.strictEqual(ov(db, sites, 'today').period.name, 'today');
});

test('a site without events says so, and one gone quiet is flagged', () => {
  const { db, sites } = freshDb(['new.test', 'old.test', 'busy.test']);
  visit(db, 'old.test', { ts: NOW - 3 * DAY });
  visit(db, 'busy.test', { ts: NOW - DAY });
  const kinds = ov(db, sites).notices.map((n) => `${n.kind} ${n.domain}`);
  assert.deepStrictEqual(kinds, ['quiet old.test', 'empty new.test']);
  assert.strictEqual(ov(db, sites).notices[0].days, 3);
});

test('a spike names the day and its top referrer', () => {
  const { db, sites } = freshDb();
  for (let d = 1; d <= 6; d++) for (let i = 0; i < 4; i++) visit(db, 'example.com', { ts: NOW - d * DAY });
  for (let i = 0; i < 25; i++) visit(db, 'example.com', { r: 'https://news.ycombinator.com/item' });
  for (let i = 0; i < 5; i++) visit(db, 'example.com');
  visit(db, 'example.com', { ts: NOW - 20 * DAY }); // history, so new referrers are looked for
  assert.ok(!ov(db, sites).notices.some((n) => n.kind === 'referrer'), 'the spike already names news.ycombinator.com');
  const spike = ov(db, sites).notices.find((n) => n.kind === 'spike');
  assert.deepStrictEqual({ ...spike }, { kind: 'spike', date: '2026-12-13', visitors: 30, ratio: 8,
    referrer: 'news.ycombinator.com', referrerVisitors: 25, domain: 'example.com' });
  // Not a spike when the busy day is small or ordinary.
  const { db: db2, sites: sites2 } = freshDb();
  for (let d = 0; d <= 6; d++) for (let i = 0; i < 10; i++) visit(db2, 'example.com', { ts: NOW - d * DAY });
  assert.ok(!ov(db2, sites2).notices.some((n) => n.kind === 'spike'));
});

test('a referrer is new when it sent nobody in the 30 days before', () => {
  const { db, sites } = freshDb();
  visit(db, 'example.com', { ts: NOW - 20 * DAY, r: 'https://old.test/' });
  for (let i = 0; i < 5; i++) visit(db, 'example.com', { r: 'https://github.com/x' });
  for (let i = 0; i < 5; i++) visit(db, 'example.com', { r: 'https://old.test/' });
  for (let i = 0; i < 4; i++) visit(db, 'example.com', { r: 'https://few.test/' });
  const refs = ov(db, sites).notices.filter((n) => n.kind === 'referrer');
  assert.deepStrictEqual(refs.map((n) => [n.referrer, n.visitors]), [['github.com', 5]]);
  // A brand new site has no history, so nothing counts as new.
  const { db: db2, sites: sites2 } = freshDb();
  for (let i = 0; i < 5; i++) visit(db2, 'example.com', { r: 'https://github.com/x' });
  assert.ok(!ov(db2, sites2).notices.some((n) => n.kind === 'referrer'));
});

test('paths that keep showing the not-found page are listed', () => {
  const { db, sites } = freshDb();
  for (let i = 0; i < 3; i++) visit(db, 'example.com', { n: '404', path: '/feed.xml', p: { path: '/feed.xml' } });
  visit(db, 'example.com', { n: '404', path: '/once', p: { path: '/once' } });
  const nf = ov(db, sites).notices.filter((n) => n.kind === 'notfound');
  assert.deepStrictEqual(nf.map((n) => [n.path, n.hits]), [['/feed.xml', 3]]);
});

test('the start page renders cards, notices and links', () => {
  const { db, sites } = freshDb(['example.com', 'new.test']);
  for (let i = 0; i < 3; i++) visit(db, 'example.com', { n: '404', path: '/feed.xml', p: { path: '/feed.xml' } });
  visit(db, 'example.com', { path: '/hello', r: 'https://github.com/' });
  const page = sitesPage({ ov: ov(db, sites), csrf: 'x' }).html;
  assert.match(page, /<h1>All sites<\/h1>/);
  assert.match(page, /href="\/\?period=7d" aria-current="true"/);
  assert.match(page, /<a class="sitecard" href="\/sites\/example\.com">/);
  assert.match(page, /<code>\/hello<\/code>/);
  assert.match(page, /\/feed\.xml showed the not-found page 3 times/);
  assert.match(page, /href="\/sites\/example\.com\?period=7d#events"/);
  assert.match(page, /No events yet\. .*href="\/sites\/new\.test\/settings"/);
  assert.match(page, /<polyline class="line" points="/);
  assert.ok(!/style=/.test(page), 'no inline styles: the CSP forbids them');
  const empty = sitesPage({ ov: ov(db, []), csrf: 'x' }).html;
  assert.match(empty, /No sites yet/);
  assert.ok(!/sitecard/.test(empty));
});

test('not-found paths are counted by the path that was missing, also without a page', () => {
  const { ingest } = require('../lib/ingest');
  const { overview: ov } = require('../lib/overview');
  const { freshDb: fresh, FIREFOX: ua } = require('./helpers');
  const { db, sites } = fresh();
  const now = Date.UTC(2026, 11, 13, 10);
  const miss = (path) => ingest(JSON.stringify({ n: '404', p: { path } }), { db, geo: null, ip: '10.0.0.1', ua, now, site: sites[0] });
  for (const p of ['/a', '/b', '/c']) miss(p); // three different ones, once each
  const found = () => ov(db, sites, { periodName: '7d', now: now + 1, tz: 'UTC' }).notices.filter((n) => n.kind === 'notfound').map((n) => [n.path, n.hits]);
  assert.deepStrictEqual(found(), []);
  miss('/a/'); miss('/a');
  assert.deepStrictEqual(found(), [['/a', 3]]);
});
