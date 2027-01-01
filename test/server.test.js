'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createServer } = require('../lib/server');
const auth = require('../lib/auth');
const { freshDb, listen, FIREFOX } = require('./helpers');

async function start(opts = {}) {
  const { db, sites } = freshDb();
  await auth.setPassword(db, 'admin', 'a long enough password');
  return { db, sites, ...await listen(createServer({ db, secureCookies: false, trustProxy: ['127.0.0.1', '::1'], ...opts })) };
}

// One page view of example.com from a browser.
const view = (t, page = '/hello', r) => fetch(`${t.base}/_tk/e`, {
  method: 'POST', headers: { 'Content-Type': 'text/plain', 'User-Agent': FIREFOX, 'X-Forwarded-For': '198.51.100.7' },
  body: JSON.stringify({ n: 'pageview', u: `https://example.com${page}`, r }),
});

async function loginCookie(base) {
  const res = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base },
    body: 'username=admin&password=a+long+enough+password',
  });
  assert.strictEqual(res.status, 303);
  return res.headers.get('set-cookie').split(';')[0];
}

test('ingest endpoint takes text/plain beacons, serves the script, and has health', async () => {
  const t = await start();
  try {
    const res = await view(t);
    assert.strictEqual(res.status, 202);
    assert.strictEqual(res.headers.get('access-control-allow-origin'), '*');
    assert.strictEqual(t.db.prepare('SELECT path FROM events').get().path, '/hello');
    const bad = await fetch(`${t.base}/_tk/e`, { method: 'POST', headers: { 'User-Agent': FIREFOX }, body: '{"n":"pageview","u":"https://nope.test/"}' });
    assert.strictEqual(bad.status, 404);
    const script = await fetch(`${t.base}/_tk/script.js`);
    assert.match(await script.text(), /sendBeacon/);
    assert.strictEqual((await fetch(`${t.base}/healthz`)).status, 200);
  } finally { await t.close(); }
});

test('the app API needs a site key', async () => {
  const t = await start();
  try {
    const body = JSON.stringify({ n: 'Opened', path: '/' });
    assert.strictEqual((await fetch(`${t.base}/api/v1/event`, { method: 'POST', body })).status, 401);
    const ok = await fetch(`${t.base}/api/v1/event`, { method: 'POST', headers: { 'X-Site-Key': t.sites[0].api_key }, body });
    assert.strictEqual(ok.status, 202);
  } finally { await t.close(); }
});

test('the dashboard needs a login and a CSRF token', async () => {
  const t = await start();
  try {
    const anon = await fetch(`${t.base}/`, { redirect: 'manual' });
    assert.strictEqual(anon.status, 303);
    assert.strictEqual(anon.headers.get('location'), '/login');
    const cookie = await loginCookie(t.base);
    const home = await fetch(`${t.base}/sites/example.com?period=7d`, { headers: { Cookie: cookie } });
    assert.strictEqual(home.status, 200);
    assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
    // no-referrer would make browsers send Origin: null and break every form.
    assert.strictEqual(home.headers.get('referrer-policy'), 'same-origin');
    const page = await home.text();
    assert.match(page, /Unique visitors/);
    const noCsrf = await fetch(`${t.base}/sites`, {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'domain=new.org',
    });
    assert.strictEqual(noCsrf.status, 403);
    const csrf = page.match(/name="_csrf" value="([^"]+)"/)[1];
    const add = await fetch(`${t.base}/sites`, {
      method: 'POST', redirect: 'manual', headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `domain=new.org&_csrf=${encodeURIComponent(csrf)}`,
    });
    assert.strictEqual(add.status, 303);
    const crossSite = await fetch(`${t.base}/sites`, {
      method: 'POST', headers: { Cookie: cookie, Origin: 'https://evil.test', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `domain=evil.org&_csrf=${encodeURIComponent(csrf)}`,
    });
    assert.strictEqual(crossSite.status, 403);
  } finally { await t.close(); }
});

test('events count by the address the trusted proxy saw, and are limited per IPv6 /64', async () => {
  const send = (t, xff) => fetch(`${t.base}/_tk/e`, {
    method: 'POST', headers: { 'User-Agent': FIREFOX, 'X-Forwarded-For': xff }, body: JSON.stringify({ n: 'pageview', u: 'https://example.com/' }),
  }).then((r) => r.status);
  const visitors = (t) => t.db.prepare('SELECT COUNT(DISTINCT visitor) AS n FROM events').get().n;
  for (const trustProxy of ['all', ['127.0.0.0/8']]) {
    const t = await start({ trustProxy });
    try {
      for (const xff of ['9.9.9.9', '1.1.1.1, 9.9.9.9', '9.9.9.9:4431']) assert.strictEqual(await send(t, xff), 202);
      assert.strictEqual(visitors(t), 1, 'what the caller wrote before it, and a port, make no new visitor');
      await send(t, '9.9.9.8');
      assert.strictEqual(visitors(t), 2);
    } finally { await t.close(); }
  }
  const t = await start({ trustProxy: ['203.0.113.1'], ingestPerMinute: 1 });
  try {
    assert.deepStrictEqual([await send(t, '9.9.9.9'), await send(t, '9.9.9.8')], [202, 429], 'the header counts only from a trusted proxy');
  } finally { await t.close(); }
  const six = await start({ ingestPerMinute: 1 });
  try {
    assert.deepStrictEqual([await send(six, '2001:db8:1:2::1'), await send(six, '2001:DB8:1:2:ffff::2'), await send(six, '2001:db8:1:3::1')], [202, 429, 202]);
  } finally { await six.close(); }
});

test('CSV export: the dashboard view as counts, logged in only, formulas defused', async () => {
  const t = await start();
  try {
    await view(t, '/b?utm_source=%3DSUM(1)'); // lands first: the visit's source
    await view(t, '/a');
    const url = `${t.base}/sites/example.com/export.csv?period=today`;
    assert.strictEqual((await fetch(url, { redirect: 'manual' })).status, 303);
    const res = await fetch(url, { headers: { Cookie: await loginCookie(t.base) } });
    assert.strictEqual(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/csv/);
    assert.match(res.headers.get('content-disposition'), /attachment; filename="example\.com-today-\d{4}-\d{2}-\d{2}\.csv"/);
    const csv = await res.text();
    assert.ok(csv.startsWith('list,value,visitors,count,count_of\r\n'));
    assert.match(csv, /\r\nsummary,page views,,2,pageviews\r\n/);
    assert.match(csv, /\r\npages,\/a,1,1,pageviews\r\n/);
    assert.match(csv, /\r\nutm sources,'=SUM\(1\),1,2,pageviews\r\n/, 'a formula is defused with a leading quote');
    assert.ok(!/(^|,)=/m.test(csv), 'no cell starts with =');
  } finally { await t.close(); }
});

test('the live count is on the dashboard and at /live, for logged-in users', async () => {
  const t = await start();
  try {
    await view(t, '/');
    assert.strictEqual((await fetch(`${t.base}/sites/example.com/live`, { redirect: 'manual' })).status, 303);
    const cookie = await loginCookie(t.base);
    const live = await fetch(`${t.base}/sites/example.com/live`, { headers: { Cookie: cookie } });
    assert.deepStrictEqual(await live.json(), { visitors: 1, counted: true });
    const page = await (await fetch(`${t.base}/sites/example.com`, { headers: { Cookie: cookie } })).text();
    assert.match(page, /<b>1<\/b> visitor now/);
    assert.strictEqual((await fetch(`${t.base}/live`, { redirect: 'manual' })).status, 303);
    const all = await fetch(`${t.base}/live`, { headers: { Cookie: cookie } });
    assert.deepStrictEqual(await all.json(), { visitors: 1, sites: { 'example.com': 1 } });
    const start = await (await fetch(`${t.base}/?period=today`, { headers: { Cookie: cookie } })).text();
    assert.match(start, /<b>1<\/b> visitor on your sites now/);
    assert.match(start, /data-live-site="example\.com"/);
  } finally { await t.close(); }
});

// Logs in, then posts a dashboard form with the page's CSRF token.
async function dashboard(t) {
  const cookie = await loginCookie(t.base);
  const page = await (await fetch(`${t.base}/`, { headers: { Cookie: cookie } })).text();
  const csrf = page.match(/name="_csrf" value="([^"]+)"/)[1];
  const get = (p) => fetch(`${t.base}${p}`, { headers: { Cookie: cookie } });
  const post = (p, fields) => fetch(`${t.base}${p}`, {
    method: 'POST', redirect: 'manual', headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...fields, _csrf: csrf }).toString(),
  });
  return { cookie, get, post };
}

test('adding a site lands on its settings, with a way to its dashboard', async () => {
  const t = await start();
  try {
    const d = await dashboard(t);
    const res = await d.post('/sites', { domain: 'new.example' });
    assert.strictEqual(res.headers.get('location'), '/sites/new.example/settings?added=1');
    const page = await (await d.get(res.headers.get('location'))).text();
    assert.match(page, /new\.example is added/);
    assert.match(page, /<a class="btn" href="\/sites\/new\.example">Open the dashboard<\/a>/);
    assert.doesNotMatch(await (await d.get('/sites/new.example/settings')).text(), /is added/);
  } finally { await t.close(); }
});

test('path rules are added and removed in a site\'s settings', async () => {
  const t = await start();
  try {
    const d = await dashboard(t);
    assert.strictEqual((await d.post('/sites/example.com/paths', { kind: 'mask', match: '/u/*' })).status, 303);
    assert.strictEqual((await d.post('/sites/example.com/paths', { kind: 'mask', match: '/u' })).status, 400);
    const settings = await (await d.get('/sites/example.com/settings')).text();
    assert.match(settings, /Count as one page <code>\/u\/\*<\/code>/);
    const id = t.db.prepare('SELECT id FROM path_rules').get().id;
    assert.strictEqual((await d.post(`/sites/example.com/paths/${id}/delete`, {})).status, 303);
    assert.strictEqual(t.db.prepare('SELECT COUNT(*) AS n FROM path_rules').get().n, 0);
  } finally { await t.close(); }
});

test('funnels are set in settings and shown on the dashboard', async () => {
  const t = await start();
  try {
    const d = await dashboard(t);
    assert.strictEqual((await d.post('/sites/example.com/funnels', { name: 'Signup', steps: '/pricing\r\nSignup' })).status, 303);
    assert.strictEqual((await d.post('/sites/example.com/funnels', { name: 'Bad', steps: '/pricing' })).status, 400);
    const page = await (await d.get('/sites/example.com?period=7d')).text();
    assert.match(page, /Funnel: Signup/);
    assert.match(page, /Event <code>Signup<\/code>/);
    const id = t.db.prepare('SELECT id FROM funnels').get().id;
    assert.strictEqual((await d.post(`/sites/example.com/funnels/${id}/delete`, {})).status, 303);
    assert.strictEqual(t.db.prepare('SELECT COUNT(*) AS n FROM funnels').get().n, 0);
  } finally { await t.close(); }
});

test('the stats API needs a read token and returns the dashboard counts as JSON', async () => {
  const t = await start();
  try {
    const tokens = require('../lib/tokens');
    const read = tokens.createToken(t.db, 'widget', 'read');
    const annotate = tokens.createToken(t.db, 'deploy', 'annotate');
    await view(t);
    const get = (p, tok) => fetch(`${t.base}${p}`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
    assert.strictEqual((await get('/api/v1/sites')).status, 401);
    assert.strictEqual((await get('/api/v1/sites', annotate)).status, 401, 'an annotate token cannot read');
    assert.strictEqual((await get('/api/v1/sites', 'tkt_notarealtokenatallnotarealtoken')).status, 401);
    const list = await (await get('/api/v1/sites', read)).json();
    assert.deepStrictEqual(list, { sites: [{ domain: 'example.com', live: 1, today: { visitors: 1, visits: 1, pageviews: 1 } }] });
    const res = await get('/api/v1/stats?site=example.com&period=7d&limit=5', read);
    assert.strictEqual(res.status, 200);
    assert.match(res.headers.get('content-type'), /application\/json/);
    const stats = await res.json();
    assert.strictEqual(stats.site, 'example.com');
    assert.strictEqual(stats.summary.pageviews, 1);
    assert.strictEqual(stats.pages[0].value, '/hello');
    assert.strictEqual(stats.series.length, 7);
    assert.ok(!JSON.stringify(stats).includes(t.sites[0].api_key), 'the site key stays out');
    assert.strictEqual((await get('/api/v1/stats?site=nope.org', read)).status, 404);
    assert.ok(t.db.prepare("SELECT last_used_at FROM tokens WHERE kind = 'api' AND name = 'widget'").get().last_used_at);
  } finally { await t.close(); }
});

test('tokens are made, shown once and revoked in the settings', async () => {
  const t = await start();
  try {
    const d = await dashboard(t);
    const made = await d.post('/settings/tokens', { name: 'Phone', scope: 'read' });
    assert.strictEqual(made.status, 200);
    const token = (await made.text()).match(/tkt_[A-Za-z0-9_-]+/)[0];
    assert.strictEqual(t.db.prepare("SELECT COUNT(*) AS n FROM tokens WHERE kind = 'api'").get().n, 1);
    const settings = await (await d.get('/settings')).text();
    assert.ok(!settings.includes(token), 'the token is not shown again');
    assert.match(settings, /Phone/);
    const id = t.db.prepare("SELECT id FROM tokens WHERE kind = 'api'").get().id;
    assert.strictEqual((await d.post(`/settings/tokens/${id}/delete`, {})).status, 303);
    assert.strictEqual((await fetch(`${t.base}/api/v1/sites`, { headers: { Authorization: `Bearer ${token}` } })).status, 401);
  } finally { await t.close(); }
});

test('annotations: added by an annotate token or in settings, and drawn on the chart', async () => {
  const NOW = Date.UTC(2026, 11, 14, 12);
  const t = await start({ now: () => NOW, tz: 'Europe/Copenhagen' });
  try {
    const tokens = require('../lib/tokens');
    const annotate = tokens.createToken(t.db, 'deploy', 'annotate');
    const read = tokens.createToken(t.db, 'widget', 'read');
    const post = (tok, body) => fetch(`${t.base}/api/v1/annotations`, {
      method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.strictEqual((await post(read, { site: 'example.com', text: 'x' })).status, 401, 'a read token cannot annotate');
    assert.strictEqual((await post(annotate, { site: 'nope.org', text: 'x' })).status, 404);
    assert.strictEqual((await post(annotate, { site: 'example.com', text: '  ' })).status, 400);
    const ok = await post(annotate, { site: 'example.com', text: 'Deployed <v1.2>' });
    assert.strictEqual(ok.status, 201);
    assert.strictEqual((await post(annotate, { site: 'example.com', text: 'Old', ts: '2026-12-10T09:00:00Z' })).status, 201);
    const d = await dashboard(t);
    assert.strictEqual((await d.post('/sites/example.com/annotations', { date: '2026-12-12', text: 'Posted on HN' })).status, 303);
    const page = await (await d.get('/sites/example.com?period=7d')).text();
    assert.strictEqual((page.match(/class="note-line"/g) || []).length, 3);
    assert.match(page, /Deployed &lt;v1.2&gt;/);
    const settings = await (await d.get('/sites/example.com/settings')).text();
    assert.match(settings, /<span class="when">2026-12-12<\/span> Posted on HN/, 'the date is the local one');
    const stats = await (await fetch(`${t.base}/api/v1/stats?site=example.com&period=7d`, { headers: { Authorization: `Bearer ${read}` } })).json();
    assert.deepStrictEqual(stats.annotations.map((a) => a.text), ['Old', 'Posted on HN', 'Deployed <v1.2>']);
    const id = t.db.prepare("SELECT id FROM annotations WHERE text = 'Old'").get().id;
    assert.strictEqual((await d.post(`/sites/example.com/annotations/${id}/delete`, {})).status, 303);
    assert.strictEqual(t.db.prepare('SELECT COUNT(*) AS n FROM annotations').get().n, 2);
  } finally { await t.close(); }
});

test('wrong logins wait longer each time per /64, and password checks take turns', async () => {
  let clock = Date.now();
  const t = await start({ trustProxy: 'all', now: () => clock });
  const login = (ip) => fetch(`${t.base}/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: t.base, 'X-Forwarded-For': ip },
    body: 'username=admin&password=wrong+password+here',
  });
  try {
    // each wrong try makes the next wait (1 s, 2 s, 4 s … up to a minute); after 10 the /64 waits 15 minutes
    const one64 = [];
    for (let i = 1; i <= 11; i++) { one64.push((await login(`2001:db8:1:2::${i.toString(16)}`)).status); clock += 61e3; }
    assert.deepStrictEqual(one64, [...Array(10).fill(401), 429], 'rotating within a /64 does not help');
    const first = await login('2001:db8:9:1::1');
    assert.strictEqual(first.status, 401);
    const again = await login('2001:db8:9:1::2');
    assert.strictEqual(again.status, 429, 'right away again: wait');
    assert.match(await again.text(), /Wait 1 s/);
    assert.strictEqual((await login('2001:db8:9:2::1')).status, 401, 'another /64 is not held back');
    // many at once from one address: two are checked, the rest told to try again in a moment
    const burst = await Promise.all(Array.from({ length: 5 }, () => login('2001:db8:9:3::1').then((r) => r.status)));
    assert.ok(burst.includes(503), `some are busy: ${burst}`);
    assert.ok(burst.includes(401));
  } finally {
    await t.close();
  }
});

test('the dashboard sends HSTS over HTTPS only, and a malformed site URL is not found', async () => {
  const t = await start();
  try {
    const cookie = await loginCookie(t.base);
    const res = await fetch(`${t.base}/sites/%E0`, { headers: { Cookie: cookie } });
    assert.strictEqual(res.status, 404);
    assert.strictEqual(res.headers.get('strict-transport-security'), null, 'not with insecure cookies (plain HTTP)');
  } finally {
    await t.close();
  }
  const s = await start({ secureCookies: true });
  try {
    const login = await fetch(`${s.base}/login`);
    assert.strictEqual(login.headers.get('strict-transport-security'), 'max-age=31536000');
    const script = await fetch(`${s.base}/_tk/script.js`);
    assert.strictEqual(script.headers.get('strict-transport-security'), null, 'never through a site\'s /_tk/ proxy');
  } finally {
    await s.close();
  }
});

test('share links show one site read-only, without a login, until revoked', async () => {
  const t = await start();
  try {
    await view(t, '/hello', 'https://news.example/x');
    const d = await dashboard(t);
    const made = await d.post('/sites/example.com/shares', { name: 'Client' });
    assert.strictEqual(made.status, 200);
    const link = (await made.text()).match(/http:\/\/[^<\s]+\/share\/(tks_[A-Za-z0-9_-]+)/);
    assert.ok(link, 'the new link is shown with the dashboard origin');
    const token = link[1];
    assert.ok(!(await (await d.get('/sites/example.com/settings')).text()).includes(token), 'shown once');

    const res = await fetch(`${t.base}/share/${token}?period=7d`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
    const body = await res.text();
    assert.match(body, /<h1>example\.com<\/h1>/);
    assert.match(body, /\/hello/);
    assert.ok(body.includes(`href="/share/${token}?period=7d&amp;f.referrer=news.example"`), 'filters stay on the share link');
    for (const hidden of ['export.csv', '/settings', 'data-live', 'Log out', 'href="/"']) assert.ok(!body.includes(hidden), `no ${hidden}`);

    assert.strictEqual((await fetch(`${t.base}/share/${token}`, { method: 'POST' })).status, 405);
    assert.strictEqual((await fetch(`${t.base}/share/${token}/../../sites/example.com`, { redirect: 'manual' })).status, 303, 'the dashboard still needs a login');
    assert.strictEqual((await fetch(`${t.base}/share/tks_${'x'.repeat(43)}`)).status, 404);

    const id = t.db.prepare("SELECT id FROM tokens WHERE kind = 'share'").get().id;
    assert.ok(t.db.prepare("SELECT last_used_at FROM tokens WHERE kind = 'share'").get().last_used_at);
    assert.strictEqual((await d.post(`/sites/example.com/shares/${id}/delete`, {})).status, 303);
    assert.strictEqual((await fetch(`${t.base}/share/${token}`)).status, 404);
  } finally { await t.close(); }
});

test('a live feed answers one site\'s live count as JSON, until revoked', async () => {
  const t = await start();
  try {
    await view(t);
    const d = await dashboard(t);
    const made = await d.post('/sites/example.com/feeds', { name: 'Status board' });
    assert.strictEqual(made.status, 200);
    const token = (await made.text()).match(/http:\/\/[^<\s]+\/live\/(tkl_[A-Za-z0-9_-]+)/)[1];
    const settings = await (await d.get('/sites/example.com/settings')).text();
    assert.ok(!settings.includes(token), 'shown once');
    assert.match(settings, /<td>Status board<\/td>/);

    const res = await fetch(`${t.base}/live/${token}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('access-control-allow-origin'), '*');
    assert.strictEqual(res.headers.get('cache-control'), 'no-store');
    const body = await res.json();
    assert.deepStrictEqual([body.site, body.visitors, body.window], ['example.com', 1, 300]);

    assert.strictEqual((await fetch(`${t.base}/live/${token}`, { method: 'POST' })).status, 405);
    assert.strictEqual((await fetch(`${t.base}/share/${token}`)).status, 404, 'a feed is not a share link');
    const share = (await (await d.post('/sites/example.com/shares', { name: 'Client' })).text()).match(/\/share\/(tks_[A-Za-z0-9_-]+)/)[1];
    assert.strictEqual((await fetch(`${t.base}/live/${share}`)).status, 404, 'nor a share link a feed');

    const id = t.db.prepare("SELECT id FROM tokens WHERE kind = 'live'").get().id;
    assert.strictEqual((await d.post(`/sites/example.com/feeds/${id}/delete`, {})).status, 303);
    assert.strictEqual((await fetch(`${t.base}/live/${token}`)).status, 404);
  } finally { await t.close(); }
});

test('a live feed of all sites answers every site\'s count and the total', async () => {
  const t = await start();
  try {
    await view(t);
    const d = await dashboard(t);
    const made = await d.post('/settings/feeds', { name: 'Status board' });
    assert.strictEqual(made.status, 200);
    const token = (await made.text()).match(/http:\/\/[^<\s]+\/live\/(tkl_[A-Za-z0-9_-]+)/)[1];
    assert.match(await (await d.get('/settings')).text(), /<td>Status board<\/td>/);
    assert.ok(!(await (await d.get('/sites/example.com/settings')).text()).includes('<td>Status board</td>'), 'not listed as one site\'s feed');

    const body = await (await fetch(`${t.base}/live/${token}`)).json();
    assert.deepStrictEqual([body.visitors, body.sites, body.window], [1, { 'example.com': 1 }, 300]);

    const id = t.db.prepare("SELECT id FROM tokens WHERE kind = 'live'").get().id;
    assert.strictEqual((await d.post(`/sites/example.com/feeds/${id}/delete`, {})).status, 303);
    assert.strictEqual((await fetch(`${t.base}/live/${token}`)).status, 200, 'a site\'s settings can\'t revoke it');
    assert.strictEqual((await d.post(`/settings/feeds/${id}/delete`, {})).status, 303);
    assert.strictEqual((await fetch(`${t.base}/live/${token}`)).status, 404);
  } finally { await t.close(); }
});

test('alerts are set, tested and turned off under Settings', async () => {
  const hooked = [];
  const hookServer = require('node:http').createServer((q, r) => { hooked.push(q.url); r.end(); });
  await new Promise((r) => hookServer.listen(0, '127.0.0.1', r));
  const t = await start();
  try {
    const d = await dashboard(t);
    assert.match(await (await d.get('/settings')).text(), /Alerts are off\./);
    assert.strictEqual((await d.post('/settings/alerts', { webhook: 'ftp://nope', format: 'json' })).status, 400);
    const hookUrl = `http://127.0.0.1:${hookServer.address().port}/h/tallykeeper?tag={text}`;
    const saved = await d.post('/settings/alerts', { webhook: hookUrl, format: 'text' });
    assert.strictEqual(saved.status, 303);
    assert.strictEqual(saved.headers.get('location'), '/settings?saved=alerts#alerts');
    const page = await (await d.get('/settings?saved=alerts')).text();
    assert.ok(page.includes(`value="${hookUrl.replace('&', '&amp;')}"`));
    assert.match(page, /<option value="text" selected>/);
    assert.match(page, /Alerts saved/);
    assert.strictEqual((await d.post('/settings/alerts/test', {})).status, 303);
    assert.strictEqual(new URL(hooked[0], 'http://x').searchParams.get('tag'), 'tallykeeper: Test. Alerts reach this webhook. http://' + new URL(t.base).host);
    assert.strictEqual((await d.post('/settings/alerts', { webhook: '' })).headers.get('location'), '/settings?saved=alerts-off#alerts');
    assert.match(await (await d.get('/settings')).text(), /Alerts are off\./);
  } finally {
    await t.close();
    await new Promise((r) => hookServer.close(r));
  }
});

test('the first admin signs in with the setup code from the log and chooses a password', async () => {
  const { db } = freshDb();
  const { setupCode } = await auth.setupCode(db, 'admin');
  let clock = Date.now();
  const { base, close } = await listen(createServer({ db, secureCookies: false, now: () => clock }));
  const post = (p, body, cookie) => fetch(`${base}${p}`, { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base, ...(cookie ? { Cookie: cookie } : {}) }, body: new URLSearchParams(body).toString() });
  try {
    assert.match(await (await fetch(`${base}/login`)).text(), /setup code the server printed/);
    assert.strictEqual((await post('/login', { code: 'WRONGCODE' })).status, 401);
    clock += 2000;   // a wrong code is a wrong try: the next waits a second
    const signed = await post('/login', { code: setupCode });
    assert.strictEqual(signed.status, 303);
    assert.strictEqual(signed.headers.get('location'), '/setup');
    const cookie = signed.headers.get('set-cookie').split(';')[0];
    const dash = await fetch(`${base}/`, { headers: { Cookie: cookie }, redirect: 'manual' });
    assert.strictEqual(dash.headers.get('location'), '/setup', 'nothing but choosing the password');
    const page = await (await fetch(`${base}/setup`, { headers: { Cookie: cookie } })).text();
    const csrf = page.match(/name="_csrf" value="([^"]+)"/)[1];
    assert.strictEqual((await post('/setup', { _csrf: csrf, password: 'a long enough password', again: 'not the same one!' }, cookie)).status, 400);
    assert.strictEqual((await post('/setup', { _csrf: csrf, password: 'short', again: 'short' }, cookie)).status, 400);
    const set = await post('/setup', { _csrf: csrf, password: 'a long enough password', again: 'a long enough password' }, cookie);
    assert.strictEqual(set.status, 303);
    const full = set.headers.get('set-cookie').split(';')[0];
    assert.strictEqual((await fetch(`${base}/`, { headers: { Cookie: full }, redirect: 'manual' })).status, 200);
    assert.strictEqual((await post('/login', { code: setupCode })).status, 401, 'the code is used up');
    clock += 2000;
    assert.strictEqual((await post('/login', { username: 'admin', password: 'a long enough password' })).status, 303);
    assert.doesNotMatch(await (await fetch(`${base}/login`)).text(), /setup code the server printed/);
  } finally {
    await close();
  }
});

test('removing a site revokes its share links and live feeds, so a new site with its id shows nothing', () => {
  const { db, sites } = freshDb(['old.example']);
  const shares = require('../lib/shares');
  const link = shares.createShare(db, sites[0].id, 'client');
  const feed = shares.createShare(db, sites[0].id, 'tv', 'live');
  const all = shares.createShare(db, null, 'everything', 'live');
  assert.strictEqual(shares.siteForShare(db, link).domain, 'old.example');
  require('../lib/sites').removeSite(db, 'old.example');
  const again = require('../lib/sites').addSite(db, 'new.example', 0);
  assert.strictEqual(again.id, sites[0].id, 'SQLite gives the id out again');
  assert.strictEqual(shares.siteForShare(db, link), null);
  assert.strictEqual(shares.feedFor(db, feed), null);
  assert.deepStrictEqual(shares.feedFor(db, all), { site: null }, 'a feed of all sites stays');
});

test('a body that is too large gets a 413, and a caller that hangs up is no error', async () => {
  const net = require('node:net');
  const { db } = freshDb();
  const { port, close } = await listen(createServer({ db, secureCookies: false }));
  const logged = [];
  const was = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  const talk = (data, hangUp) => new Promise((resolve) => {
    let got = '';
    const c = net.connect(port, '127.0.0.1', () => { c.write(data); if (hangUp) setTimeout(() => c.destroy(), 50); });
    c.on('data', (d) => { got += d; });
    c.on('error', () => {});
    c.on('close', () => resolve(got));
  });
  try {
    const head = (n) => `POST /_tk/e HTTP/1.1\r\nHost: x\r\nContent-Length: ${n}\r\n\r\n`;
    assert.match(await talk(head(200000) + 'x'.repeat(200000)), /^HTTP\/1\.1 413 /);
    await talk(`${head(500)}abc`, true);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepStrictEqual(logged, []);
  } finally {
    console.error = was;
    await close();
  }
});

test('a request line that is no URL gets a 400, and the server goes on', async () => {
  const net = require('node:net');
  const { db } = freshDb();
  const { port, close } = await listen(createServer({ db, secureCookies: false }));
  const ask = (target) => new Promise((resolve, reject) => {
    let got = '';
    const c = net.connect(port, '127.0.0.1', () => c.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    c.on('data', (d) => { got += d; });
    c.on('error', reject);
    c.on('close', () => resolve(Number(got.split(' ')[1])));
  });
  try {
    for (const target of ['//', '//[/../_tk/e', 'http://%zz/']) assert.strictEqual(await ask(target), 400, target);
    assert.strictEqual(await ask('/healthz'), 200);
  } finally {
    await close();
  }
});

test('a forwarded event counts for the visitor in X-Tk-Visitor, but only with a site\'s key', async () => {
  const t = await start();
  try {
    const send = (visitor, key) => fetch(`${t.base}/_tk/e`, {
      method: 'POST', body: JSON.stringify({ n: 'pageview', u: 'https://example.com/' }),
      headers: { 'User-Agent': FIREFOX, 'X-Forwarded-For': '203.0.113.9', ...(visitor && { 'X-Tk-Visitor': visitor }), ...(key && { 'X-Site-Key': key }) },
    });
    const visitors = () => t.db.prepare('SELECT COUNT(DISTINCT visitor) AS n FROM events').get().n;
    for (const ip of ['198.51.100.1', '198.51.100.2']) assert.strictEqual((await send(ip)).status, 202);
    assert.strictEqual(visitors(), 1, 'without a key the header is ignored');
    for (const ip of ['198.51.100.1', '198.51.100.2']) assert.strictEqual((await send(ip, t.sites[0].api_key)).status, 202);
    assert.strictEqual(visitors(), 3);
    assert.strictEqual((await send('198.51.100.3', 'tk_wrong')).status, 401);
    assert.strictEqual((await fetch(`${t.base}/_tk/ping?check=nothing`)).status, 204);
  } finally { await t.close(); }
});

test('a new site shows its steps until the first visit, and the check runs from its settings', async () => {
  const t = await start();
  const Cookie = await loginCookie(t.base);
  const get = async (p) => (await fetch(`${t.base}${p}`, { headers: { Cookie } })).text();
  try {
    const page = await get('/sites/example.com/settings');
    assert.match(page, /Start counting example\.com/);
    assert.match(page, new RegExp(`header_up X-Site-Key ${t.sites[0].api_key}`));
    assert.match(page, /data-waiting="\/sites\/example\.com\/live"/);
    assert.match(await get('/sites/example.com'), /No visits yet/);
    assert.match(await get('/sites/example.com/live'), /"counted":false/);
    await view(t);
    assert.doesNotMatch(await get('/sites/example.com/settings'), /Start counting|data-waiting/);
    assert.doesNotMatch(await get('/sites/example.com'), /No visits yet/);
    // the check itself, for a site on this machine that isn't there
    require('../lib/sites').addSite(t.db, 'localhost');
    const csrf = page.match(/name="_csrf" value="([^"]+)"/)[1];
    const res = await fetch(`${t.base}/sites/localhost/check`, { method: 'POST', body: `_csrf=${csrf}`,
      headers: { Cookie, Origin: t.base, 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.strictEqual(res.status, 200);
    assert.match(await res.text(), /To fix/);
  } finally { await t.close(); }
});

test('the time zone: chosen in the settings, unless the server is started with one', async () => {
  for (const tz of [undefined, 'Asia/Tokyo']) {
    const t = await start({ tz });
    const Cookie = await loginCookie(t.base);
    try {
      const page = await (await fetch(`${t.base}/settings`, { headers: { Cookie } })).text();
      if (tz) { assert.match(page, /Asia\/Tokyo, set by/); continue; }
      assert.match(page, /<option selected>UTC</, 'the default, until one is chosen');
      const csrf = page.match(/name="_csrf" value="([^"]+)"/)[1];
      const save = (zone) => fetch(`${t.base}/settings/tz`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ _csrf: csrf, tz: zone }).toString(),
        headers: { Cookie, Origin: t.base, 'Content-Type': 'application/x-www-form-urlencoded' } });
      assert.strictEqual((await save('Nowhere')).status, 400);
      assert.strictEqual((await save('America/New_York')).status, 303);
      assert.strictEqual(require('../lib/zone').zoneOf(t.db), 'America/New_York');
    } finally { await t.close(); }
  }
});

test('every dashboard page asks search engines not to index it, and the tracker does not', async () => {
  const t = await start();
  try {
    for (const p of ['/login', '/', '/share/tks_none']) {
      const res = await fetch(t.base + p, { redirect: 'manual' });
      assert.strictEqual(res.headers.get('x-robots-tag'), 'noindex, nofollow', p);
    }
    assert.strictEqual((await fetch(`${t.base}/_tk/script.js`)).headers.get('x-robots-tag'), null);
  } finally { await t.close(); }
});

test('a login the browser drops over plain HTTP is explained', async () => {
  const t = await start({ secureCookies: true });
  try {
    const lost = await fetch(`${t.base}/setup`, { redirect: 'manual' });
    assert.strictEqual(lost.headers.get('location'), '/login?lost=1');
    const page = await (await fetch(`${t.base}/login?lost=1`)).text();
    assert.match(page, /didn&#39;t keep the login/);
    assert.match(page, /data-needs-https hidden/);
  } finally { await t.close(); }
});

test('a site can be added as an address', () => {
  const { db } = freshDb([]);
  const sites = require('../lib/sites');
  assert.strictEqual(sites.addSite(db, 'https://www.Example.org/blog?x=1').domain, 'example.org');
  assert.deepStrictEqual(sites.ensureSites(db, ['https://example.org/', 'http://shop.example.org:8080']), ['shop.example.org']);
  assert.throws(() => sites.addSite(db, 'https://'), /not a domain/);
});
