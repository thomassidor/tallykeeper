'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createPings, checkAddress, watchAddress, checkSite, findSnippet } = require('../lib/check');

const TRACKER = '/*! tallykeeper tracker | AGPL-3.0 */';
const SNIPPET = '<script defer src="/_tk/script.js" data-outbound></script>';
const fail = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });

// A little internet: urls maps an address without its query string to a body,
// a [status, body], an error to throw, or a function of the URL.
const web = (urls) => async (href) => {
  const u = new URL(href);
  let r = urls[u.origin + u.pathname];
  if (typeof r === 'function') r = r(u);
  if (r === undefined) r = fail('ECONNREFUSED');
  if (r instanceof Error) throw r;
  const [status, body, url] = Array.isArray(r) ? r : [200, r];
  return { status, url: url || href, body: [Buffer.from(body)] };
};

const LOCAL = { host: 'example.com', key: 'none', visitor: false, forwardedFor: true };

async function site(urls, seen = LOCAL, known = ['example.com']) {
  const pings = createPings();
  const fetchImpl = web({
    'https://example.com/': `<head>${SNIPPET}</head>`,
    'https://example.com/_tk/script.js': TRACKER,
    'https://example.com/_tk/ping': (u) => { if (seen) pings.seen(u.searchParams.get('check'), seen); return ''; },
    ...urls,
  });
  const lines = await checkSite('example.com', { pings, fetchImpl, ownHost: 'stats.example.com', isSite: (d) => known.includes(d) });
  return { ok: lines.every((l) => l.ok), text: lines.filter((l) => !l.ok).map((l) => l.text).join('\n') };
}

test('a site in order: a proxy on the same machine, or a forwarding with the key', async () => {
  assert.ok((await site({})).ok);
  assert.ok((await site({}, { host: 'stats.example.com', key: 'right', visitor: true, forwardedFor: true })).ok);
});

test('the site check says what is missing', async () => {
  const cases = [
    [{ 'https://example.com/': '<p>hello</p>' }, LOCAL, /snippet isn't on the home page/],
    [{ 'https://example.com/': `<!-- ${SNIPPET} -->` }, LOCAL, /snippet isn't on the home page/],
    [{ 'https://example.com/_tk/script.js': '<!DOCTYPE html>' }, LOCAL, /doesn't forward \/_tk\//],
    [{ 'https://example.com/_tk/script.js': [502, ''] }, LOCAL, /no answer from tallykeeper \(502\)/],
    [{}, null, /another tallykeeper/],
    [{}, { ...LOCAL, key: 'wrong' }, /not a key of this tallykeeper/],
    [{}, { ...LOCAL, key: 'right' }, /leaves out X-Tk-Visitor/],
    [{}, { ...LOCAL, forwardedFor: false }, /all visitors count as one/],
    [{}, { ...LOCAL, host: 'stats.example.com' }, /all visitors count as one/],
    [{ 'https://example.com/': '<script src="/_tk/script.js" data-domain="old.example"></script>' }, LOCAL, /counts for old\.example, which isn't a site/],
    [{ 'https://example.com/': [200, SNIPPET, 'https://shop.test/'] }, LOCAL, /sends its visitors on to shop\.test\. Add shop\.test/],
  ];
  for (const [urls, seen, expected] of cases) {
    const r = await site(urls, seen);
    assert.ok(!r.ok);
    assert.match(r.text, expected);
  }
});

test('a site that is only at www, or that nobody answers for', async () => {
  const www = { 'https://example.com/': fail('ENOTFOUND'), 'https://www.example.com/': SNIPPET,
    'https://www.example.com/_tk/script.js': TRACKER };
  assert.match((await site(www)).text, /another tallykeeper/, 'it looked at www, where this test has no ping');
  assert.match((await site({ 'https://example.com/': fail('ENOTFOUND') })).text, /example\.com doesn't lead anywhere/);
});

test('the snippet with the full address loads straight from tallykeeper', async () => {
  const pings = createPings();
  const lines = await checkSite('example.com', { pings, ownHost: 'stats.example.com', isSite: () => true, fetchImpl: web({
    'https://example.com/': '<script defer src=https://stats.example.com/_tk/script.js></script>',
    'https://stats.example.com/_tk/script.js': TRACKER,
    'https://stats.example.com/_tk/ping': (u) => { pings.seen(u.searchParams.get('check'), { ...LOCAL, host: 'stats.example.com' }); return ''; },
  }) });
  assert.deepStrictEqual(lines.map((l) => l.ok), [true, true]);
  assert.match(lines[1].text, /straight from tallykeeper/);
});

test('the snippet is found however its tag is written', () => {
  assert.deepStrictEqual(findSnippet("<SCRIPT data-domain='a.example' src='/_tk/script.js?v=1' defer>"), { src: '/_tk/script.js?v=1', domain: 'a.example' });
  assert.strictEqual(findSnippet('<script src="/other/script.js"></script>'), null);
  assert.deepStrictEqual(findSnippet('<script>a</script><!-- x --><script defer src="/_tk/script.js"></script>'), { src: '/_tk/script.js', domain: null });
  const started = Date.now();
  for (const odd of ['<!--', '<script ']) assert.strictEqual(findSnippet(odd.repeat(1e5)), null);
  assert.ok(Date.now() - started < 2000, 'an odd page takes no time');
});

test('the address check: only a ping that comes in counts, and each failure has its fix', async () => {
  const pings = createPings();
  const at = (r) => checkAddress('stats.example.com', pings, { fetchImpl: web({ 'https://stats.example.com/_tk/ping': r }) });
  assert.strictEqual(await at((u) => { pings.seen(u.searchParams.get('check'), LOCAL); return ''; }), null);
  assert.match(await at('hello'), /something else answers/);
  assert.match(await at(fail('ENOTFOUND')), /doesn't lead anywhere\. Add a DNS record/);
  assert.match(await at(fail('ECONNREFUSED')), /ports 80 and 443/);
  assert.match(await at(fail('ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR')), /no valid HTTPS certificate/);
  pings.seen('made-up', LOCAL); // an id nobody waits for is ignored
});

test('at start, each reason is logged once, and then that the address works', async () => {
  const pings = createPings();
  const answers = [fail('ENOTFOUND'), fail('ENOTFOUND'), fail('ENOTFOUND'), fail('ECONNREFUSED')];
  const lines = [];
  await new Promise((done) => {
    const log = { log: (l) => { lines.push(l); if (/works/.test(l)) done(); } };
    const alive = setInterval(() => {}, 1000); // the watcher's timers don't keep a process running
    watchAddress('stats.example.com', pings, { delays: Array(9).fill(1), log, fetchImpl: web({
      'https://stats.example.com/_tk/ping': (u) => answers.shift() || (pings.seen(u.searchParams.get('check'), LOCAL), '') }) });
    test.after(() => clearInterval(alive));
  });
  assert.strictEqual(lines.length, 3);
  assert.match(lines[0], /doesn't lead anywhere/);
  assert.match(lines[1], /nothing answers/);
  assert.match(lines[2], /https:\/\/stats\.example\.com works/);
});
