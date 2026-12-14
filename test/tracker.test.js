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
    console,
  };
  window.window = window;
  vm.runInNewContext(SOURCE, { ...window, window });
  sent.fire = (type, e = {}) => (listeners[type] || []).forEach((fn) => fn({ type, ...e }));
  sent.window = window;
  return sent;
}

test('a page view keeps UTM tags but no other query string, and sends the referrer once', () => {
  const sent = run('https://example.com/a?token=secret&utm_source=news#x', {}, 'https://ref.test/page');
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].to, 'https://example.com/_tk/e');
  assert.deepStrictEqual(sent[0].body, { n: 'pageview', u: 'https://example.com/a?utm_source=news', d: 'example.com', r: 'https://ref.test/page' });
});

test('data-404 sends a 404 event with the path instead of a page view', () => {
  const sent = run('https://www.example.com/old-post?ref=x', { 'data-404': '' }, 'https://ref.test/');
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual(sent[0].body, { n: '404', u: 'https://www.example.com/old-post', d: 'example.com', r: 'https://ref.test/', p: { path: '/old-post' } });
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
