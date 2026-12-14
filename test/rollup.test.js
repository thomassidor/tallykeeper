'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ingest } = require('../lib/ingest');
const q = require('../lib/queries');
const rollup = require('../lib/rollup');
const { period } = require('../lib/time');
const { runJobs } = require('../lib/retention');
const { setRetention } = require('../lib/sites');
const { freshDb, FIREFOX, IPHONE } = require('./helpers');

const NOW = Date.UTC(2026, 11, 14, 15, 20);
const TZ = 'Europe/Copenhagen';
const DAY = 864e5;

// 60 days of visits at all hours, so local and UTC days cut through visits,
// with referrers, pages and engagement.
function seed(db) {
  let seedN = 7;
  const rand = () => { seedN = (seedN * 16807) % 2147483647; return seedN / 2147483647; };
  const refs = [undefined, 'https://github.com/x', 'https://news.ycombinator.com/', 'https://duckduckgo.com/'];
  for (let d = 60; d >= 0; d--) {
    for (let k = 0; k < 12; k++) {
      let ts = NOW - d * DAY - Math.floor(rand() * DAY);
      if (ts > NOW) continue;
      const ip = `10.0.${k}.${Math.floor(rand() * 3)}`;
      const ua = k % 2 ? FIREFOX : IPHONE;
      const send = (body) => ingest(JSON.stringify(body), { db, geo: null, ip, ua, now: ts });
      send({ n: 'pageview', u: `https://example.com/p/${k % 5}?utm_source=s${k % 3}`, r: refs[k % 4] });
      if (rand() < 0.6) { ts += 40e3; send({ n: 'pageview', u: `https://example.com/q/${k % 4}` }); }
      if (rand() < 0.5) { ts += 5e3; send({ n: 'engagement', u: `https://example.com/q/${k % 4}`, e: Math.floor(rand() * 60) * 1000, s: 70 }); }
      if (rand() < 0.2) { ts += 5e3; send({ n: 'Signup', u: 'https://example.com/q/0' }); }
    }
  }
}

function compare(db, siteId, pd, label) {
  const raw = { siteId, from: pd.from, to: pd.to, filters: {} };
  const fast = { ...raw, now: NOW };
  assert.deepStrictEqual(q.summary(db, fast), q.summary(db, raw), `${label}: summary`);
  assert.deepStrictEqual(q.timeseries(db, fast, pd), q.timeseries(db, raw, pd), `${label}: timeseries`);
  for (const col of q.BREAKDOWNS) {
    const a = q.breakdown(db, fast, col, 50).map((x) => ({ ...x }));
    const b = q.breakdown(db, raw, col, 50).map((x) => ({ ...x }));
    if (col === 'path') for (const x of [...a, ...b]) { x.time = x.time && Math.round(x.time); x.scroll = x.scroll && Math.round(x.scroll); }
    assert.deepStrictEqual(a, b, `${label}: ${col}`);
  }
  for (const which of ['entry', 'exit']) {
    assert.deepStrictEqual(q.visitPages(db, fast, which, 50).map((x) => ({ ...x })), q.visitPages(db, raw, which, 50).map((x) => ({ ...x })), `${label}: ${which}`);
  }
}

test('rollups give exactly the numbers of the raw tables, for every period', () => {
  const { db, sites: [site] } = freshDb();
  seed(db);
  for (const name of ['today', '7d', '30d', '90d', '12mo']) compare(db, site.id, period(name, NOW, TZ), name);
  compare(db, site.id, period('custom', NOW, TZ, { from: '2026-10-20', to: '2026-12-01' }), 'custom');
  const built = db.prepare('SELECT COUNT(*) AS n FROM rollup_days').get().n;
  assert.ok(built >= 60, `days rolled up: ${built}`);
  assert.ok(!db.prepare('SELECT 1 FROM rollup_days WHERE day >= ?').get(Math.floor(NOW / DAY) * DAY), 'today is never rolled up');
});

test('filters and a missing now read the raw tables', () => {
  const { db, sites: [site] } = freshDb();
  seed(db);
  const pd = period('30d', NOW, TZ);
  q.summary(db, { siteId: site.id, from: pd.from, to: pd.to, filters: {} });
  q.summary(db, { siteId: site.id, from: pd.from, to: pd.to, filters: { referrer: 'github.com' }, now: NOW });
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM rollup_days').get().n, 0);
});

test('the jobs build rollups, and retention drops them with the events', () => {
  const { db, sites: [site] } = freshDb();
  seed(db);
  assert.strictEqual(runJobs(db, NOW).rolledUp, 31, 'a month per run, newest first');
  assert.ok(db.prepare('SELECT 1 FROM rollup_days WHERE day = ?').get(Math.floor(NOW / DAY) * DAY - DAY), 'yesterday is built first');
  assert.ok(runJobs(db, NOW).rolledUp > 0, 'then the rest');
  assert.strictEqual(runJobs(db, NOW).rolledUp, 0, 'nothing new to build');
  setRetention(db, site.id, 20);
  runJobs(db, NOW);
  const first = db.prepare('SELECT MIN(day) AS d FROM rollup_days').get().d;
  assert.ok(first >= NOW - 21 * DAY, 'no rollup is older than the retention period');
  compare(db, site.id, period('90d', NOW, TZ), 'after retention');
});

test('a site\'s rollups go with it', () => {
  const { db, sites: [site] } = freshDb();
  seed(db);
  rollup.buildAll(db, NOW);
  db.prepare('DELETE FROM sites WHERE id = ?').run(site.id);
  for (const t of ['rollup_days', 'rollup_totals', 'rollup_lists']) assert.strictEqual(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 0, t);
});
