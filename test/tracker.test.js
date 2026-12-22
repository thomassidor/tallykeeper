'use strict';
// Runs public/script.js against a fake page and records what it sends.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'public', 'script.js'), 'utf8');

function run(href, attrs = {}, referrer = '', navExtra = {}, env = {}) {
  const sent = [];
  const listeners = {};
  const on = (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); };
  const url = new URL(href);
  const script = {
    src: `${url.origin}/_tk/script.js`,
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    hasAttribute: (n) => n in attrs,
  };
  const window = {
    addEventListener: on,
    location: { hostname: url.hostname, protocol: url.protocol, origin: url.origin, pathname: url.pathname, search: url.search, host: url.host },
    document: { currentScript: script, referrer, addEventListener: on, hidden: false, ...(env.document || {}) },
    navigator: { sendBeacon: (to, body) => { sent.push({ to, body: JSON.parse(body) }); return true; }, ...navExtra },
    history: { pushState() {} },
    Date: env.Date || Date,
    setTimeout: (fn) => { fn(); return 0; },
    ...(env.window || {}),
    console,
  };
  window.window = window;
  vm.runInNewContext(SOURCE, { ...window, window });
  sent.fire = (type, e = {}) => (listeners[type] || []).forEach((fn) => fn({ type, ...e }));
  sent.window = window;
  sent.document = window.document;
  return sent;
}

test('a page view keeps UTM tags but no other query string, and sends the referrer once', () => {
  const sent = run('https://example.com/a?token=secret&utm_source=news#x', {}, 'https://ref.test/page');
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].to, 'https://example.com/_tk/e');
  assert.deepStrictEqual(sent[0].body, { n: 'pageview', u: 'https://example.com/a?utm_source=news', d: 'example.com', r: 'https://ref.test' });
});

test('data-404 sends a 404 event with the path instead of a page view', () => {
  const sent = run('https://www.example.com/old-post?ref=x', { 'data-404': '' }, 'https://ref.test/');
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual(sent[0].body, { n: '404', u: 'https://www.example.com/old-post', d: 'example.com', r: 'https://ref.test', p: { path: '/old-post' } });
});

test('nothing is sent from localhost unless data-debug is set', () => {
  assert.strictEqual(run('http://localhost:3000/').length, 0);
});

test('data-respect-gpc sends nothing when Global Privacy Control or Do Not Track is on', () => {
  assert.strictEqual(run('https://example.com/', { 'data-respect-gpc': '' }, '', { globalPrivacyControl: true }).length, 0);
  assert.strictEqual(run('https://example.com/', { 'data-respect-gpc': '' }, '', { doNotTrack: '1' }).length, 0);
  assert.strictEqual(run('https://example.com/', { 'data-respect-gpc': '' }, '', { doNotTrack: '0' }).length, 1);
  // Without the attribute the signals are not looked at: the tracker stores
  // and follows nothing either way (PRIVACY.md).
  assert.strictEqual(run('https://example.com/', {}, '', { globalPrivacyControl: true }).length, 1);
});

test('engagement: time in use is sent when the page is hidden, once, with the page it belongs to', () => {
  let clock = 1e6;
  const doc = { hidden: false, documentElement: { scrollHeight: 2000, scrollTop: 0, clientHeight: 500 }, body: null };
  const sent = run('https://example.com/post?utm_source=x', {}, '', {}, { Date: { now: () => clock }, document: doc });
  sent.window.document.documentElement = doc.documentElement;
  clock += 10e3; sent.fire('pointermove');
  clock += 5e3;
  sent.window.document.hidden = true; sent.fire('visibilitychange');
  clock += 1e3; sent.fire('pagehide');
  const reports = sent.filter((x) => x.body.n === 'engagement');
  assert.strictEqual(reports.length, 1);
  assert.deepStrictEqual(reports[0].body, { n: 'engagement', u: 'https://example.com/post?utm_source=x', d: 'example.com', e: 15e3, s: 30 });
});

test('engagement: an idle stretch counts at most 30 seconds', () => {
  let clock = 1e6;
  const sent = run('https://example.com/', {}, '', {}, { Date: { now: () => clock } });
  clock += 10 * 60e3; sent.fire('keydown');
  sent.fire('pagehide');
  assert.strictEqual(sent.find((x) => x.body.n === 'engagement').body.e, 30e3);
});

test('events go by fetch without cookies or the page\'s address, where the browser can', () => {
  const calls = [];
  const Request = function () {};
  Request.prototype.keepalive = false;
  const fetch = (to, init) => { calls.push({ to, ...init }); return Promise.reject(new Error('blocked')); };
  const sent = run('https://example.com/a?token=secret', {}, 'https://example.com/b?token=secret', {}, { window: { fetch, Request } });
  assert.strictEqual(sent.length, 0, 'no beacon');
  assert.strictEqual(calls.length, 1);
  const { to, body, ...init } = calls[0];
  assert.strictEqual(to, 'https://example.com/_tk/e');
  assert.deepStrictEqual(init, { method: 'POST', keepalive: true, credentials: 'omit', referrerPolicy: 'strict-origin' });
  assert.ok(!body.includes('secret'), body);
});

test('nothing that goes wrong in the tracker reaches the page', () => {
  const sent = run('https://example.com/', { 'data-downloads': 'pdf,c++,(' });
  assert.strictEqual(sent.length, 1, 'an odd list of file types stops nothing');
  const circular = {};
  circular.self = circular;
  sent.window.tallykeeper('x', circular);
  sent.window.navigator.sendBeacon = () => { throw new Error('no'); };
  sent.window.tallykeeper('y');
  sent.window.location.pathname = '/next';
  sent.window.history.pushState({}, '', '/next');
  sent.fire('pagehide');
  assert.strictEqual(sent.length, 1);
});

test('pushState still does and returns what the page\'s own did, and throws what it threw', () => {
  const pushState = (a) => { if (a === 'bad') throw new Error('theirs'); return 'theirs'; };
  const sent = run('https://example.com/', {}, '', {}, { window: { history: { pushState } } });
  assert.strictEqual(sent.window.history.pushState('ok'), 'theirs');
  assert.throws(() => sent.window.history.pushState('bad'), /theirs/);
});

test('events from before the script wait for the page view, which brings the referrer', () => {
  const early = () => {};
  early.q = [['Early', { a: 1 }]];
  const sent = run('https://example.com/', {}, 'https://ref.test/', {}, { window: { tallykeeper: early } });
  assert.deepStrictEqual(sent.map((x) => [x.body.n, x.body.r]), [['pageview', 'https://ref.test'], ['Early', undefined]]);
});

test('a page loaded ahead counts when it is shown, not before', () => {
  const sent = run('https://example.com/', {}, '', {}, { document: { prerendering: true, hidden: true } });
  sent.window.tallykeeper('Early');
  sent.window.history.pushState();
  sent.fire('pagehide');
  assert.strictEqual(sent.length, 0);
  sent.document.hidden = false;
  sent.fire('prerenderingchange');
  assert.deepStrictEqual(sent.map((x) => x.body.n), ['pageview', 'Early']);
});

test('the snippet twice on a page counts once, but two sites count one each', () => {
  const sent = run('https://example.com/');
  const again = (attrs) => run('https://example.com/', attrs, '', {}, { window: { tallykeeper: sent.window.tallykeeper } });
  assert.strictEqual(again({}).length, 0);
  assert.strictEqual(again({ 'data-domain': 'other.org' }).length, 1);
});

test('going back to a page kept in memory views it again', () => {
  let clock = 1e6;
  const sent = run('https://example.com/a', {}, 'https://ref.test/', {}, { Date: { now: () => clock } });
  sent.fire('pageshow', { persisted: false }); // the first load
  clock += 5e3;
  sent.fire('pagehide');
  sent.document.hidden = true; sent.fire('visibilitychange');
  clock += 3600e3;
  sent.document.hidden = false; sent.fire('visibilitychange');
  sent.fire('pageshow', { persisted: true });
  clock += 2e3;
  sent.fire('pagehide');
  assert.deepStrictEqual(sent.map((x) => [x.body.n, x.body.e]), [['pageview', undefined], ['engagement', 5e3], ['pageview', undefined], ['engagement', 2e3]]);
  assert.strictEqual(sent[2].body.r, undefined, 'the referrer came with the first view');
});
