'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { ingest, buildEvent, cleanProps, IngestError } = require('../lib/ingest');
const { freshDb, FIREFOX } = require('./helpers');

const NOW = Date.UTC(2026, 11, 13, 10);
const ctx = (db, extra = {}) => ({ db, geo: null, ip: '203.0.113.5', ua: FIREFOX, now: NOW, ...extra });

test('stores a pageview with only the allowed fields', () => {
  const { db } = freshDb();
  ingest(JSON.stringify({
    n: 'pageview',
    u: 'https://www.example.com/blog/post?token=secret&utm_source=newsletter&utm_campaign=dec#top',
    r: 'https://news.ycombinator.com/item?id=1',
  }), ctx(db));
  const row = db.prepare('SELECT * FROM events').get();
  assert.strictEqual(row.path, '/blog/post');
  assert.strictEqual(row.referrer, 'news.ycombinator.com');
  assert.strictEqual(row.utm_source, 'newsletter');
  assert.strictEqual(row.utm_campaign, 'dec');
  assert.strictEqual(row.browser, 'Firefox');
  const dump = JSON.stringify(Object.values(row).map((v) => (v instanceof Uint8Array ? '' : v)));
  assert.ok(!dump.includes('secret'), 'query string must not be stored');
  assert.ok(!dump.includes('203.0.113.5'), 'IP must not be stored');
  assert.ok(!dump.includes('Gecko'), 'full user agent must not be stored');
});

test('the schema has no column for IP, user agent or full URLs', () => {
  const { db } = freshDb();
  const cols = db.prepare("SELECT name FROM pragma_table_info('events')").all().map((c) => c.name);
  for (const bad of ['ip', 'user_agent', 'ua', 'url', 'query', 'cookie']) assert.ok(!cols.includes(bad), bad);
});

test('a trailing slash is dropped from paths, but / stays', () => {
  const { db, sites } = freshDb();
  const path = (u) => buildEvent({ n: 'pageview', u }, ctx(db)).path;
  assert.strictEqual(path('https://example.com/blog/'), '/blog');
  assert.strictEqual(path('https://example.com/blog//'), '/blog');
  assert.strictEqual(path('https://example.com/'), '/');
  assert.strictEqual(buildEvent({ n: 'Signup', path: '/a/?x=1' }, ctx(db, { site: sites[0] })).path, '/a');
});

test('internal referrers are dropped', () => {
  const { db } = freshDb();
  const row = buildEvent({ n: 'pageview', u: 'https://example.com/b', r: 'https://example.com/a' }, ctx(db));
  assert.strictEqual(row.referrer, null);
});

test('rejects unknown sites, bad input and drops bots', () => {
  const { db } = freshDb();
  assert.throws(() => ingest(JSON.stringify({ n: 'pageview', u: 'https://evil.test/' }), ctx(db)), (e) => e instanceof IngestError && e.status === 404);
  assert.throws(() => ingest('not json', ctx(db)), (e) => e.status === 400);
  assert.throws(() => ingest(JSON.stringify({ u: 'https://example.com/' }), ctx(db)), (e) => e.status === 400);
  assert.throws(() => ingest(JSON.stringify({ n: 'pageview', u: 'javascript:alert(1)' }), ctx(db)), (e) => e.status === 400);
  assert.throws(() => ingest('x'.repeat(5000), ctx(db)), (e) => e.status === 413);
  assert.strictEqual(ingest(JSON.stringify({ n: 'pageview', u: 'https://example.com/' }), ctx(db, { ua: 'Googlebot/2.1 (+http://www.google.com/bot.html)' })), false);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 0);
});

test('data-domain overrides the URL host', () => {
  const { db } = freshDb(['example.com', 'other.org']);
  const row = buildEvent({ n: 'pageview', u: 'https://staging.example.com/', d: 'other.org' }, ctx(db));
  assert.strictEqual(row.site_id, 2);
});

test('browser events must come from a page on the site or the host they were sent to', () => {
  const { db } = freshDb(['example.com', 'other.org']);
  const send = (origin, host, d = 'example.com') => ingest(JSON.stringify({ n: 'pageview', u: 'https://example.com/', d }), ctx(db, { origin, host }));
  assert.strictEqual(send('https://example.com', 'stats.test'), true);
  assert.strictEqual(send('https://www.example.com', 'stats.test'), true);
  assert.strictEqual(send('https://blog.example.com', 'stats.test'), true);
  assert.strictEqual(send('https://shop.test', 'shop.test'), true, 'through the /_tk/ proxy, data-domain can name another site');
  assert.strictEqual(send(undefined, 'stats.test'), true, 'no Origin: not a browser page, let through');
  for (const bad of ['https://evil.test', 'https://notexample.com', 'https://example.com.evil.test', 'null']) {
    assert.throws(() => send(bad, 'example.com'), (e) => e.status === 403, bad);
  }
  assert.throws(() => send('https://example.com', 'stats.test', 'other.org'), (e) => e.status === 403, 'sent straight to tallykeeper, data-domain must match the page');
});

test('props are capped and flattened', () => {
  const many = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`k${i}`, i]));
  assert.strictEqual(Object.keys(JSON.parse(cleanProps(many))).length, 10);
  const p = JSON.parse(cleanProps({ plan: 'pro', n: 3, ok: true, nested: { a: 1 }, arr: [1], long: 'x'.repeat(500) }));
  assert.deepStrictEqual(Object.keys(p), ['plan', 'n', 'ok', 'long']);
  assert.strictEqual(p.long.length, 100);
  assert.strictEqual(cleanProps([1, 2]), null);
});

test('the app API takes an authenticated site and skips the bot filter', () => {
  const { db, sites } = freshDb();
  ingest(JSON.stringify({ n: 'Signup', path: '/onboard?x=1', p: { plan: 'pro' } }), ctx(db, { ua: 'node', site: sites[0] }));
  const row = db.prepare('SELECT * FROM events').get();
  assert.strictEqual(row.name, 'Signup');
  assert.strictEqual(row.path, '/onboard');
  assert.strictEqual(row.browser, null);
});

test('ensureSites adds missing sites and never removes any', () => {
  const { ensureSites, listSites } = require('../lib/sites');
  const { db } = freshDb(['example.com']);
  assert.deepStrictEqual(ensureSites(db, ['example.com', 'www.Other.org']), ['other.org']);
  assert.deepStrictEqual(ensureSites(db, ['other.org']), []);
  assert.deepStrictEqual(listSites(db).map((s) => s.domain), ['example.com', 'other.org']);
});

test('a page on a subdomain that counts as the site is not its own referrer', () => {
  const { db } = freshDb();
  const ref = (r) => buildEvent({ n: 'pageview', u: 'https://app.example.com/x', d: 'example.com', r }, ctx(db)).referrer;
  assert.strictEqual(ref('https://app.example.com/y'), null);
  assert.strictEqual(ref('https://blog.example.com/y'), 'blog.example.com');
});
