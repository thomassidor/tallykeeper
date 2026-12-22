'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ingest } = require('../lib/ingest');
const alerts = require('../lib/alerts');
const { freshDb, FIREFOX } = require('./helpers');

const NOW = Date.UTC(2026, 11, 13, 10);
const TZ = 'Europe/Copenhagen';
const DAY = 864e5;

let ipN = 0;
function visit(db, domain, { ts = NOW, r, path = '/' } = {}) {
  ipN++;
  const ip = `10.${(ipN >> 16) & 255}.${(ipN >> 8) & 255}.${ipN & 255}`;
  return ingest(JSON.stringify({ n: 'pageview', u: `https://${domain}${path}`, r }), { db, geo: null, ip, ua: FIREFOX, now: ts });
}

// A fake webhook that records what it was sent, and answers with `status`.
function hook(status = 200) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, ...init }); return { ok: status < 300, status }; };
  return { calls, fetchImpl };
}

function spikeDb() {
  const { db, sites } = freshDb(['a.test', 'new.test']);
  for (let d = 1; d <= 6; d++) for (let i = 0; i < 4; i++) visit(db, 'a.test', { ts: NOW - d * DAY });
  for (let i = 0; i < 30; i++) visit(db, 'a.test', { r: 'https://news.ycombinator.com/item' });
  return { db, sites };
}

test('a spike is sent once, with a link, and a site with no events is not news', async () => {
  const { db } = spikeDb();
  const h = hook();
  alerts.configure(db, { url: 'https://hooks.example/x', baseUrl: 'https://stats.example/' });
  const opts = { now: NOW, tz: TZ, fetchImpl: h.fetchImpl };
  const sent = await alerts.check(db, opts);
  assert.deepStrictEqual(sent.map((a) => `${a.site} ${a.kind}`), ['a.test spike']);
  assert.strictEqual(h.calls.length, 1);
  const call = h.calls[0];
  assert.strictEqual(call.method, 'POST');
  assert.strictEqual(call.headers['Content-Type'], 'application/json');
  const b = JSON.parse(call.body);
  assert.match(b.text, /^a\.test: Spike\. news\.ycombinator\.com sent 30 of 30 visitors/);
  assert.match(b.text, /https:\/\/stats\.example\/sites\/a\.test\?/);
  assert.strictEqual(b.content, b.text);
  assert.strictEqual(b.alerts[0].kind, 'spike');

  assert.deepStrictEqual(await alerts.check(db, { ...opts, now: NOW + 3600e3 }), [], 'not again an hour later');
  assert.strictEqual(h.calls.length, 1, 'nothing new, no request');
});

test('a failed send is tried again at the next check', async () => {
  const { db } = spikeDb();
  const down = hook(500);
  alerts.configure(db, { url: 'https://hooks.example/x' });
  await assert.rejects(alerts.check(db, { now: NOW, tz: TZ, fetchImpl: down.fetchImpl }), /answered 500/);
  assert.match(alerts.config(db).lastError, /answered 500/);
  const up = hook();
  const sent = await alerts.check(db, { now: NOW + 3600e3, tz: TZ, fetchImpl: up.fetchImpl });
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(alerts.config(db).lastError, null);
  assert.strictEqual(alerts.config(db).lastSent, NOW + 3600e3);
});

test('a quiet site is sent once per quiet spell, and keys are forgotten after 30 days', async () => {
  const { db } = freshDb(['old.test']);
  visit(db, 'old.test', { ts: NOW - 3 * DAY });
  const h = hook();
  alerts.configure(db, { url: 'https://hooks.example/x' });
  const opts = { tz: TZ, fetchImpl: h.fetchImpl };
  assert.deepStrictEqual((await alerts.check(db, { ...opts, now: NOW })).map((a) => a.kind), ['quiet']);
  assert.strictEqual((await alerts.check(db, { ...opts, now: NOW + DAY })).length, 0, 'still the same quiet spell');
  // Back, then quiet again: a new spell.
  visit(db, 'old.test', { ts: NOW + DAY });
  assert.strictEqual((await alerts.check(db, { ...opts, now: NOW + 4 * DAY })).length, 1);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM alerts_sent').get().n, 2);
  await alerts.check(db, { ...opts, now: NOW + 40 * DAY });
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM alerts_sent WHERE ts < ?').get(NOW + 10 * DAY).n, 0);
});

test('the text format, and several alerts in one message', () => {
  const two = [
    { site: 'a.test', kind: 'quiet', title: 'Quiet', text: 'No events for 3 days.', url: null },
    { site: 'b.test', kind: 'referrer', title: 'New referrer', text: 'x.test sent visitors.', url: 'https://s/b' },
  ];
  const t = alerts.body(two, 'text');
  assert.strictEqual(t.type, 'text/plain; charset=utf-8');
  assert.strictEqual(t.data, 'tallykeeper, 2 things worth a look:\n- a.test: Quiet. No events for 3 days.\n- b.test: New referrer. x.test sent visitors. https://s/b');
  const long = Array.from({ length: 200 }, (_, i) => ({ ...two[0], site: `s${i}.test` }));
  assert.ok(alerts.body(long, 'text').data.length <= 1900);
});

test('{text} in the URL gets the message, by GET, for webhooks like Homey\'s', async () => {
  const h = hook();
  const one = [{ site: 'a.test', kind: 'quiet', title: 'Quiet', text: 'No events for 3 days & more?', url: null }];
  await alerts.post('https://webhook.homey.app/abc/tallykeeper?tag={text}', one, { fetchImpl: h.fetchImpl });
  assert.strictEqual(h.calls[0].method, 'GET');
  assert.strictEqual(h.calls[0].body, undefined);
  const u = new URL(h.calls[0].url);
  assert.strictEqual(u.pathname, '/abc/tallykeeper');
  assert.strictEqual(u.searchParams.get('tag'), 'a.test: Quiet. No events for 3 days & more?');
  const many = Array.from({ length: 50 }, (_, i) => ({ ...one[0], site: `s${i}.test` }));
  await alerts.post('https://x.test/?tag={text}', many, { fetchImpl: h.fetchImpl });
  assert.ok(new URL(h.calls[1].url).searchParams.get('tag').length <= 500);
});

test('the webhook is set in the settings, checked, and taken from the old environment once', async () => {
  const { db } = spikeDb();
  const h = hook();
  assert.deepStrictEqual(await alerts.check(db, { now: NOW, tz: TZ, fetchImpl: h.fetchImpl }), [], 'off without a webhook');
  assert.strictEqual(h.calls.length, 0);
  assert.throws(() => alerts.configure(db, { url: 'ftp://x.test/' }), /http or https/);
  assert.throws(() => alerts.configure(db, { url: 'not a url' }), /full URL/);
  assert.throws(() => alerts.configure(db, { url: 'https://x.test/', format: 'xml' }), /format/);

  const env = { TK_ALERT_WEBHOOK: 'https://webhook.homey.app/abc/tallykeeper?tag={text}', TK_DASHBOARD_URL: 'https://stats.example' };
  assert.strictEqual(alerts.adoptEnv(db, env), true);
  assert.deepStrictEqual({ ...alerts.config(db), lastSent: undefined },
    { url: env.TK_ALERT_WEBHOOK, format: 'json', baseUrl: 'https://stats.example', lastSent: undefined, lastError: null });
  alerts.configure(db, { url: '' });
  assert.strictEqual(alerts.adoptEnv(db, env), false, 'only once: turning alerts off holds');
  assert.strictEqual(alerts.config(db).url, null);
  await assert.rejects(alerts.sendTest(db, { fetchImpl: h.fetchImpl }), /set a webhook first/);
});

test('findings that don\'t fit in the message wait for the next check', async () => {
  const names = Array.from({ length: 12 }, (_, i) => `quite-a-long-name-for-a-site-${i}.test`);
  const { db } = freshDb(names);
  for (const n of names) visit(db, n, { ts: NOW - 3 * DAY });
  const h = hook();
  alerts.configure(db, { url: 'https://hooks.example/x?tag={text}' });
  const opts = { now: NOW, tz: TZ, fetchImpl: h.fetchImpl };
  const got = [];
  for (let i = 0; i < 12 && got.length < 12; i++) got.push(...await alerts.check(db, { ...opts, now: NOW + i * 3600e3 }));
  assert.deepStrictEqual(got.map((a) => a.site).sort(), [...names].sort(), 'each once');
  assert.ok(h.calls.length > 1);
  const said = h.calls.map((c) => decodeURIComponent(c.url)).join(' ');
  for (const n of names) assert.ok(said.includes(n), n);
});

test('a finding that is still there after a month is not sent again', async () => {
  const { db } = freshDb(['a.test']);
  visit(db, 'a.test', { ts: NOW - 3 * DAY });
  const h = hook();
  alerts.configure(db, { url: 'https://hooks.example/x' });
  for (let d = 0; d <= 40; d += 10) await alerts.check(db, { now: NOW + d * DAY, tz: TZ, fetchImpl: h.fetchImpl });
  assert.strictEqual(h.calls.length, 1);
});
