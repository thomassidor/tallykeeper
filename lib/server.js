'use strict';
// The HTTP server: event ingest, the tracker script and the dashboard.
// It never logs requests: an access log would hold the IP addresses that the
// rest of tallykeeper is careful never to store.

const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const { ingest, IngestError } = require('./ingest');
const sites = require('./sites');
const auth = require('./auth');
const q = require('./queries');
const { period, localMidnight } = require('./time');
const { layout } = require('./dashboard/html');
const views = require('./dashboard/views');
const { toCsv } = require('./export');
const { overview } = require('./overview');
const tokens = require('./tokens');
const notes = require('./annotations');
const shares = require('./shares');
const alerts = require('./alerts');
const zone = require('./zone');
const { createPings, checkSite } = require('./check');
const { createLimiter } = require('keeperkit/auth');
const { clientAddress, limitKey, proxyTrust } = require('keeperkit/http');

const PUBLIC = path.join(__dirname, '..', 'public');
const STATIC = {
  '/_tk/script.js': { file: 'script.js', type: 'text/javascript; charset=utf-8', cache: 'public, max-age=3600' },
  '/static/app.css': { file: 'static/app.css', type: 'text/css; charset=utf-8', cache: 'public, max-age=300' },
  '/static/app.js': { file: 'static/app.js', type: 'text/javascript; charset=utf-8', cache: 'public, max-age=300' },
  '/static/mark.svg': { file: 'static/mark.svg', type: 'image/svg+xml', cache: 'public, max-age=86400' },
  '/favicon.ico': { file: 'static/mark.svg', type: 'image/svg+xml', cache: 'public, max-age=86400' },
};

const DASHBOARD_BASE = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin', // not no-referrer: that makes Chrome send Origin: null on form posts
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'interest-cohort=(), browsing-topics=()',
  'Cache-Control': 'no-store',
};

// What /settings?saved=… says after a change.
const SETTINGS_NOTICES = {
  passkey: 'Passkey added. You can log in with it now.',
  password: 'Password set.',
  tz: 'Time zone saved.',
  alerts: 'Alerts saved. They are checked every hour.',
  'alerts-off': 'Alerts are off.',
  'alerts-test': 'Sent a test alert. Check that it arrived.',
};

const LOST_LOGIN = "Enter the setup code first. If you just did, your browser didn't keep the login: open the dashboard over https://, or see the note about HTTPS below.";

const API_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

const INGEST_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Site-Key',
  'Access-Control-Max-Age': '86400',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

// A fixed-window counter per key, held in memory only and cleared each window.
function limiter(max, windowMs) {
  let counts = new Map();
  const t = setInterval(() => { counts = new Map(); }, windowMs);
  t.unref();
  return {
    hit(key) {
      const n = (counts.get(key) || 0) + 1;
      counts.set(key, n);
      return n <= max;
    },
    stop() { clearInterval(t); },
  };
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let chunks = [];
    // Past the limit nothing more is kept, and the connection is closed after
    // the answer (see handle()).
    req.on('data', (c) => {
      size += c.length;
      if (size <= limit) { chunks.push(c); return; }
      chunks = [];
      reject(new IngestError(413, 'body too large'));
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function createServer(opts) {
  // tz: the time zone when it is set from outside (TK_TZ); without it, the one
  // chosen in the dashboard counts.
  const { db, geo = null, tz: fixedTz = null, pings = createPings(), trustProxy = ['127.0.0.1', '::1'], secureCookies = true } = opts;
  const now = opts.now || (() => Date.now());
  const zoneNow = () => zone.zoneOf(db, fixedTz);
  // Whose X-Forwarded-For is believed, for the visitor's address and the limits alike.
  const trust = { trustProxy: proxyTrust(trustProxy) };
  // The key a limit counts by: the address, or an IPv6 address's /64.
  const addressKey = (req) => limitKey(req, trust);
  // keeperkit's users, sessions (one per browser, in the database) and passkeys.
  // signIns limits wrong logins, by address (1 s, 2 s, 4 s …, then 15 minutes
  // after 10) and by login name (20 from anywhere, then one every 30 s).
  // Password checks take turns across all addresses (keeperkit's cap).
  const { users, signIns } = auth.createAuth(db, { secureCookies, ...trust, now });
  // Over HTTPS, browsers are told to keep to it. Only the dashboard sends this:
  // /_tk/ answers also reach visitors through the sites' own proxies.
  const DASHBOARD_HEADERS = secureCookies ? { ...DASHBOARD_BASE, 'Strict-Transport-Security': 'max-age=31536000' } : DASHBOARD_BASE;
  const ingestLimit = limiter(opts.ingestPerMinute || 600, 60e3);
  // Passkeys can't be guessed, so they have a limit of their own, by address
  // only: wrong passwords don't hold up a passkey.
  const passkeyLimit = createLimiter({ max: 10, windowMs: 15 * 60e3, now });
  const tooMany = (wait) => `Too many wrong attempts. Wait ${Math.ceil(wait / 1000)} s.`;
  const apiLimit = limiter(opts.apiPerMinute || 120, 60e3);
  const files = {};
  for (const [route, f] of Object.entries(STATIC)) files[route] = { ...f, body: fs.readFileSync(path.join(PUBLIC, f.file)) };
  if (opts.demo) {
    // A test page for trying the tracker on the buildbox (never in production).
    const fx = path.join(__dirname, '..', 'test', 'fixtures');
    const demoPage = { type: 'text/html; charset=utf-8', cache: 'no-store', body: fs.readFileSync(path.join(fx, 'demo.html')) };
    files['/_tk/demo'] = demoPage;
    files['/_tk/demo/next'] = demoPage;
    files['/_tk/demo.js'] = { type: 'text/javascript; charset=utf-8', cache: 'no-store', body: fs.readFileSync(path.join(fx, 'demo.js')) };
  }

  function send(res, status, body, headers = {}) {
    res.writeHead(status, headers);
    res.end(body);
  }

  function page(res, status, title, body, sess) {
    send(res, status, layout({ title, body, user: sess && !sess.setup && sess.username, csrf: sess && sess.csrf, geo: geo && geo.enabled }),
      { ...DASHBOARD_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
  }

  // The dashboard's own address, for links to copy. Secure cookies mean it is
  // served over HTTPS, even when the proxy in front talks plain HTTP to us.
  function originOf(req) {
    return `${secureCookies ? 'https' : 'http'}://${req.headers.host}`;
  }

  // WebAuthn's relying party: the dashboard's host name, without the port.
  function rpIdOf(req) {
    return String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1');
  }

  function sendJson(res, status, body, headers = {}) {
    send(res, status, JSON.stringify(body), { ...DASHBOARD_HEADERS, ...headers, 'Content-Type': 'application/json' });
  }

  async function readJson(req) {
    try { return JSON.parse(await readBody(req, 16384)); } catch (err) {
      if (err instanceof IngestError) throw err;
      return null;
    }
  }

  // Passkey login, before there is a session: POST /login/passkey/options
  // for a challenge, then POST /login/passkey with what the browser signed.
  async function handlePasskeyLogin(req, res, p) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'use POST' }, { Allow: 'POST' });
    if (!sameOrigin(req)) return sendJson(res, 403, { error: 'cross-origin request refused' });
    if (p === '/login/passkey/options') {
      if (!apiLimit.hit(`p${addressKey(req)}`)) return sendJson(res, 429, { error: 'Too many attempts. Wait a minute.' });
      return sendJson(res, 200, users.signInOptions({ origin: originOf(req) }));
    }
    const wait = passkeyLimit.wait(addressKey(req));
    if (wait) return sendJson(res, 429, { error: tooMany(wait) });
    const body = await readJson(req);
    let user;
    try {
      user = body && users.signIn(body, { origin: originOf(req) });
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.message });
    }
    if (!user) {
      passkeyLimit.fail(addressKey(req));
      return sendJson(res, 401, { error: "That passkey didn't work. It may have been removed." });
    }
    passkeyLimit.ok(addressKey(req));
    // the browser is known for a password login too
    return sendJson(res, 200, { to: '/' }, { 'Set-Cookie': [users.cookieFor(req, user), ...signIns.remember(req, user.login)] });
  }

  // Adding a passkey while logged in: POST /settings/passkeys/options, then
  // POST /settings/passkeys. JSON bodies carry the form token as _csrf.
  async function handlePasskeyAdd(req, res, p, sess) {
    const body = await readJson(req);
    if (!body || !csrfOk(sess, body._csrf)) return sendJson(res, 403, { error: 'bad form token, reload the page' });
    try {
      if (p === '/settings/passkeys/options') return sendJson(res, 200, users.registrationOptions(sess.user_id, { origin: originOf(req) }));
      users.register(sess.user_id, body, { origin: originOf(req), name: body.name });
    } catch (err) {
      const msg = err.code === 'passkey_taken' ? "Couldn't add the passkey: that passkey is already added." : err.code === 'passkey_failed' ? `Couldn't add the passkey: ${err.message.replace(/^That passkey didn't work: /, '')}` : err.message;
      return sendJson(res, err.status && err.status < 500 ? 400 : 500, { error: msg });
    }
    return sendJson(res, 200, { to: '/settings?saved=passkey' });
  }

  // The signed-in admin, in the shape the pages use, or null. setup: signed in
  // with a setup code, to choose a password and nothing else.
  function sessionOf(req) {
    const me = users.fromRequest(req);
    if (!me) return null;
    return { user_id: me.id, username: me.login || me.name, csrf: me.session && me.session.csrf, setup: !!me.mustSetPassword };
  }
  // a user's passkeys as the settings page lists them (times in ms)
  const passkeyRows = (userId) => users.listPasskeys(userId).map((k) => ({ id: k.id, name: k.name, created_at: Date.parse(k.createdAt), last_used_at: k.lastUsedAt ? Date.parse(k.lastUsedAt) : null }));
  const csrfOk = (sess, given) => {
    if (!sess || !sess.csrf || typeof given !== 'string') return false;
    const a = Buffer.from(sess.csrf), b = Buffer.from(given);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  function redirect(res, to, headers = {}) {
    send(res, 303, '', { ...DASHBOARD_HEADERS, ...headers, Location: to });
  }

  // Forms are only accepted from our own pages.
  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin || origin === 'null') return !origin;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }

  // Who a forwarded event is from. A site's web server on another machine sends
  // the visitor's address in X-Tk-Visitor, since the proxy in front of
  // tallykeeper replaces X-Forwarded-For. It is believed only with a site's key,
  // which visitors never see. As with any address, it is used and not stored.
  function forwarded(req) {
    const given = req.headers['x-site-key'];
    if (given === undefined) return null;
    const site = sites.siteByKey(db, given);
    const visitor = String(req.headers['x-tk-visitor'] || '').trim();
    // a request as if the visitor had connected here, for keeperkit's address functions
    return { site, from: net.isIP(visitor) ? { headers: {}, socket: { remoteAddress: visitor } } : null };
  }
  const warned = new Set(); // sites whose forwarding leaves the address out

  async function handleIngest(req, res, url) {
    if (req.method === 'OPTIONS') return send(res, 204, '', INGEST_HEADERS);
    if (req.method !== 'POST') return send(res, 405, '', { ...INGEST_HEADERS, Allow: 'POST, OPTIONS' });
    const via = url.pathname === '/_tk/e' ? forwarded(req) : null;
    const from = (via && via.site && via.from) || req;
    if (!ingestLimit.hit(addressKey(from))) return send(res, 429, '', INGEST_HEADERS);
    if (via && !via.site) return send(res, 401, 'the X-Site-Key in the forwarding is not a key of this tallykeeper', INGEST_HEADERS);
    if (via && !via.from && !warned.has(via.site.id)) {
      warned.add(via.site.id);
      console.error(`The forwarding with the key of ${via.site.domain} leaves out X-Tk-Visitor, so its visitors count as one. Copy it again from the site's settings.`);
    }
    let site = null;
    if (url.pathname === '/api/v1/event') {
      site = sites.siteByKey(db, req.headers['x-site-key']);
      if (!site) return send(res, 401, 'a valid X-Site-Key is required', INGEST_HEADERS);
    }
    const raw = await readBody(req, 8192);
    ingest(raw, { db, geo, ip: clientAddress(from, trust), ua: req.headers['user-agent'] || '', origin: req.headers.origin, host: req.headers.host, now: now(), site });
    return send(res, 202, '', INGEST_HEADERS);
  }

  // GET /_tk/ping?check=<id>: a check (lib/check.js) asking whether an address
  // leads here, and what the proxies on the way pass on.
  function handlePing(req, res, url) {
    if (!ingestLimit.hit(addressKey(req))) return send(res, 429, '', INGEST_HEADERS);
    const via = forwarded(req);
    pings.seen(url.searchParams.get('check'), {
      host: req.headers.host,
      key: !via ? 'none' : via.site ? 'right' : 'wrong',
      visitor: !!(via && via.from),
      forwardedFor: trust.trustProxy.headers(req) && !!req.headers['x-forwarded-for'],
    });
    return send(res, 204, '', INGEST_HEADERS);
  }

  function apiJson(res, status, body, headers = {}) {
    send(res, status, JSON.stringify(body), { ...API_HEADERS, ...headers });
  }

  // The stats API: GET /api/v1/sites and GET /api/v1/stats?site=…, with a
  // read token. The same counts as the dashboard, as JSON.
  function handleApi(req, res, url) {
    if (req.method !== 'GET') return apiJson(res, 405, { error: 'use GET' }, { Allow: 'GET' });
    const tok = tokens.checkToken(db, req.headers.authorization, 'read');
    if (!tok) return apiJson(res, 401, { error: 'a read token is required: Authorization: Bearer tkt_…' }, { 'WWW-Authenticate': 'Bearer' });
    if (!apiLimit.hit(`t${tok.id}`)) return apiJson(res, 429, { error: 'too many requests' });
    if (url.pathname === '/api/v1/sites') {
      const pd = period('today', now(), zoneNow());
      return apiJson(res, 200, { sites: sites.listSites(db).map((s) => {
        const sum = q.summary(db, { siteId: s.id, from: pd.from, to: pd.to, filters: {}, now: now() });
        return { domain: s.domain, live: q.live(db, s.id, now()), today: { visitors: sum.visitors, visits: sum.visits, pageviews: sum.pageviews } };
      }) });
    }
    const site = sites.getSite(db, url.searchParams.get('site') || '');
    if (!site) return apiJson(res, 404, { error: 'unknown site: pass ?site=example.com' });
    const limit = Math.min(100, Math.max(1, Math.floor(Number(url.searchParams.get('limit'))) || 10));
    return apiJson(res, 200, statsJson(siteData(site, url.searchParams, limit)));
  }

  // POST /api/v1/annotations with an annotate token:
  // { "site": "example.com", "text": "Deployed v1.2", "ts": optional ms or ISO time }
  async function handleAnnotate(req, res) {
    if (req.method !== 'POST') return apiJson(res, 405, { error: 'use POST' }, { Allow: 'POST' });
    const tok = tokens.checkToken(db, req.headers.authorization, 'annotate');
    if (!tok) return apiJson(res, 401, { error: 'an annotate token is required: Authorization: Bearer tkt_…' }, { 'WWW-Authenticate': 'Bearer' });
    if (!apiLimit.hit(`t${tok.id}`)) return apiJson(res, 429, { error: 'too many requests' });
    let body;
    try { body = JSON.parse(await readBody(req, 4096)); } catch { return apiJson(res, 400, { error: 'the body must be JSON' }); }
    const site = body && sites.getSite(db, String(body.site || ''));
    if (!site) return apiJson(res, 404, { error: 'unknown site' });
    try {
      const id = notes.addAnnotation(db, site.id, notes.parseTime(body.ts, now()), body.text, now());
      return apiJson(res, 201, { id });
    } catch (err) {
      return apiJson(res, 400, { error: err.message });
    }
  }

  // GET /share/<token>: one site's dashboard, read-only, for whoever has the
  // link. No session, so nothing here can change anything.
  function handleShare(req, res, url) {
    const headers = { ...DASHBOARD_HEADERS, 'X-Robots-Tag': 'noindex, nofollow' };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, '', { ...headers, Allow: 'GET, HEAD' });
    if (!apiLimit.hit(`s${addressKey(req)}`)) return send(res, 429, 'too many requests', headers);
    const token = url.pathname.slice('/share/'.length);
    const site = shares.siteForShare(db, token);
    if (!site) {
      return send(res, 404, layout({ title: 'Not found', share: true,
        body: views.notFoundPage({ text: 'This share link doesn\'t work. It may have been revoked.', home: false }) }),
      { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
    }
    const d = { ...siteData(site, url.searchParams), share: true, base: url.pathname, live: undefined };
    return send(res, 200, layout({ title: site.domain, share: true, body: views.sitePage(d), geo: geo && geo.enabled }),
      { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
  }

  // GET /live/<token>: the live visitor count as JSON, for one site or all of
  // them, for a widget or a smart-home tile. The secret URL is the only auth,
  // so it says nothing but domains and counts.
  function handleLiveFeed(req, res, url) {
    const headers = { ...API_HEADERS, 'Access-Control-Allow-Origin': '*', 'X-Robots-Tag': 'noindex, nofollow' };
    const json = (status, body, extra = {}) => send(res, status, req.method === 'HEAD' ? '' : JSON.stringify(body), { ...headers, ...extra });
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'use GET' }, { Allow: 'GET, HEAD' });
    if (!apiLimit.hit(`l${addressKey(req)}`)) return json(429, { error: 'too many requests' });
    const feed = shares.feedFor(db, url.pathname.slice('/live/'.length));
    if (!feed) return json(404, { error: 'this live feed doesn\'t work; it may have been revoked' });
    const meta = { window: q.LIVE_WINDOW / 1000, at: new Date(now()).toISOString() };
    if (feed.site) return json(200, { site: feed.site.domain, visitors: q.live(db, feed.site.id, now()), ...meta });
    return json(200, { ...liveCounts(), ...meta });
  }

  // The live count of every site and their total.
  function liveCounts() {
    const counts = {};
    let visitors = 0;
    for (const s of sites.listSites(db)) visitors += (counts[s.domain] = q.live(db, s.id, now()));
    return { visitors, sites: counts };
  }

  async function form(req) {
    return new URLSearchParams(await readBody(req, 16384));
  }

  async function handleDashboard(req, res, url) {
    const sess = sessionOf(req);
    const p = url.pathname;
    const post = req.method === 'POST';

    if (post && !sameOrigin(req)) return send(res, 403, 'cross-origin form refused', DASHBOARD_HEADERS);
    if (p === '/login/passkey' || p === '/login/passkey/options') return handlePasskeyLogin(req, res, p);

    if (p === '/login') {
      if (sess) return redirect(res, sess.setup ? '/setup' : '/');
      const setup = !users.list().some((u) => u.hasPassword);
      const show = (status, error) => page(res, status, 'Log in', views.loginPage({ setup, error, needsHttps: secureCookies }));
      if (!post) return show(200, url.searchParams.has('lost') ? LOST_LOGIN : null);
      const f = await form(req);
      let r;
      try {
        // a setup code (from the server's log) signs in only to choose the
        // password; it names no login, so only the address counts
        r = f.has('code') ? await signIns.run(req, null, () => users.signInWithSetupCode(f.get('code')))
          : await signIns.run(req, f.get('username'), (key) => users.signInWithPassword(f.get('username'), f.get('password'), { key }));
      } catch (err) {
        if (err.code === 'busy') return show(503, 'Too many logins at once. Try again in a moment.');
        throw err;
      }
      if (r.wait) return show(429, tooMany(r.wait));
      if (!r.who) return show(401, f.has('code') ? 'That setup code is not right, or it has expired. The newest one is last in the log; a restart makes a new one.' : 'Wrong username or password.');
      return redirect(res, r.who.mustSetPassword ? '/setup' : '/', { 'Set-Cookie': [users.cookieFor(req, r.who), ...r.cookies] });
    }

    // Straight after a setup code there is a session, unless the browser dropped its cookie.
    if (!sess) return redirect(res, p === '/setup' ? '/login?lost=1' : '/login');

    // Signed in with a setup code: choose the password, then on to the dashboard.
    if (sess.setup || p === '/setup') {
      if (p !== '/setup') return redirect(res, '/setup');
      if (!sess.setup) return redirect(res, '/');
      const show = (error, status = 200) => page(res, status, 'Choose a password', views.setupPage({ login: sess.username, csrf: sess.csrf, min: auth.MIN_PASSWORD, error,
        zones: fixedTz ? null : zone.zones(), zone: zoneNow(), guess: !zone.stored(db) }), sess);
      if (!post) return show();
      const f = await form(req);
      if (!csrfOk(sess, f.get('_csrf'))) return send(res, 403, 'bad form token, reload the page', DASHBOARD_HEADERS);
      if (f.get('password') !== f.get('again')) return show('The two passwords differ.', 400);
      try {
        const me = await users.setPassword(sess.user_id, f.get('password'));
        if (!fixedTz && f.get('tz')) try { zone.setZone(db, f.get('tz')); } catch { /* one this server doesn't know: the default stays */ }
        return redirect(res, sites.listSites(db).length ? '/settings?saved=password' : '/', { 'Set-Cookie': users.cookieFor(req, me) });
      } catch (err) {
        if (err.code === 'password_too_short') return show(`Use a password of at least ${auth.MIN_PASSWORD} characters.`, 400);
        throw err;
      }
    }

    if (post && (p === '/settings/passkeys' || p === '/settings/passkeys/options')) return handlePasskeyAdd(req, res, p, sess);

    let f = null;
    if (post) {
      f = await form(req);
      if (!csrfOk(sess, f.get('_csrf'))) return send(res, 403, 'bad form token, reload the page', DASHBOARD_HEADERS);
    }

    if (p === '/logout' && post) {
      return redirect(res, '/login', { 'Set-Cookie': users.clearCookie(req) });
    }

    if (p === '/' || p === '/sites') {
      if (post) {
        try {
          const s = sites.addSite(db, f.get('domain'), now());
          return redirect(res, `${views.sitePath(s.domain)}/settings?added=1`);
        } catch (err) {
          return page(res, 400, 'All sites', views.sitesPage({ ov: overviewData(url.searchParams), csrf: sess.csrf, error: err.message }), sess);
        }
      }
      return page(res, 200, 'All sites', views.sitesPage({ ov: overviewData(url.searchParams), csrf: sess.csrf }), sess);
    }

    if (p === '/live' && !post) return sendJson(res, 200, liveCounts());

    if (p === '/settings' || p.startsWith('/settings/')) {
      const show = (extra = {}, status = 200) => page(res, status, 'Settings',
        views.globalSettingsPage({ tokens: tokens.listTokens(db), feeds: shares.listShares(db, null, 'live'), passkeys: passkeyRows(sess.user_id), alerts: alerts.config(db), zones: fixedTz ? null : zone.zones(), zone: zoneNow(), csrf: sess.csrf, origin: originOf(req),
          notice: SETTINGS_NOTICES[url.searchParams.get('saved')] || null, ...extra }), sess);
      if (p === '/settings' && !post) return show();
      const del = p.match(/^\/settings\/tokens\/(\d+)\/delete$/);
      if (post && del) { tokens.removeToken(db, del[1]); return redirect(res, '/settings'); }
      const delFeed = p.match(/^\/settings\/feeds\/(\d+)\/delete$/);
      if (post && delFeed) { shares.removeShare(db, null, delFeed[1]); return redirect(res, '/settings#feeds'); }
      if (post && p === '/settings/feeds') {
        try {
          return show({ newFeed: { name: f.get('name'), token: shares.createShare(db, null, f.get('name'), 'live') } });
        } catch (err) {
          return show({ error: err.message }, 400);
        }
      }
      const delKey = p.match(/^\/settings\/passkeys\/(\d+)\/delete$/);
      if (post && delKey) { users.removePasskey(sess.user_id, delKey[1]); return redirect(res, '/settings'); }
      if (post && p === '/settings/tz' && !fixedTz) {
        try { zone.setZone(db, f.get('tz')); } catch (err) { return show({ error: err.message }, 400); }
        return redirect(res, '/settings?saved=tz');
      }
      if (post && p === '/settings/alerts') {
        try {
          alerts.configure(db, { url: f.get('webhook'), format: f.get('format') || 'json', baseUrl: originOf(req) });
        } catch (err) {
          return show({ error: err.message }, 400);
        }
        return redirect(res, `/settings?saved=${alerts.config(db).url ? 'alerts' : 'alerts-off'}#alerts`);
      }
      if (post && p === '/settings/alerts/test') {
        try {
          await alerts.sendTest(db);
        } catch (err) {
          return show({ error: `The test alert didn't go through: ${err.message}.` }, 502);
        }
        return redirect(res, '/settings?saved=alerts-test#alerts');
      }
      if (post && p === '/settings/tokens') {
        try {
          return show({ newToken: { name: f.get('name'), value: tokens.createToken(db, f.get('name'), f.get('scope')) } });
        } catch (err) {
          return show({ error: err.message }, 400);
        }
      }
      return page(res, 404, 'Not found', views.notFoundPage(), sess);
    }

    const m = p.match(/^\/sites\/([^/]+)(?:\/(settings|goals|paths|funnels|annotations|shares|feeds|retention|delete|check|export\.csv|live)(?:\/(\d+)\/delete)?)?$/);
    let domain = null;
    try { domain = m && decodeURIComponent(m[1]); } catch { /* a malformed %-escape: not found */ }
    const site = domain && sites.getSite(db, domain);
    if (!site) return page(res, 404, 'Not found', views.notFoundPage(), sess);
    const action = m[2];

    if (!action && !post) return page(res, 200, site.domain, views.sitePage(siteData(site, url.searchParams)), sess);

    const settings = (extra = {}, status = 200) => page(res, status, `${site.domain} settings`,
      views.settingsPage({ site, goals: sites.listGoals(db, site.id), pathRules: sites.listPathRules(db, site.id), funnels: sites.listFunnels(db, site.id), annotations: notes.listAnnotations(db, site.id), shares: shares.listShares(db, site.id), feeds: shares.listShares(db, site.id, 'live'), origin: originOf(req), tz: zoneNow(), waiting: !sites.hasEvents(db, site.id), csrf: sess.csrf, ...extra }), sess);

    if (action === 'live' && !post) return sendJson(res, 200, { visitors: q.live(db, site.id, now()), counted: sites.hasEvents(db, site.id) });

    if (action === 'export.csv' && !post) {
      const d = siteData(site, url.searchParams, 1000);
      const day = new Date(now()).toISOString().slice(0, 10);
      return send(res, 200, toCsv(d), {
        ...DASHBOARD_HEADERS,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${site.domain.replace(/[^a-z0-9.-]/g, '')}-${d.period.name}-${day}.csv"`,
      });
    }

    if (action === 'settings' && !post) return settings({ notice: url.searchParams.get('saved') ? 'Saved.' : null, added: url.searchParams.has('added') });
    if (!post) return page(res, 404, 'Not found', views.notFoundPage(), sess);

    try {
      if (action === 'goals' && m[3]) sites.removeGoal(db, site.id, m[3]);
      else if (action === 'goals') sites.addGoal(db, site.id, f.get('kind'), f.get('match'));
      else if (action === 'annotations' && m[3]) notes.removeAnnotation(db, site.id, m[3]);
      else if (action === 'annotations') {
        const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f.get('date') || '');
        if (!dm) throw new Error('pick a date for the annotation');
        notes.addAnnotation(db, site.id, localMidnight(Number(dm[1]), Number(dm[2]), Number(dm[3]), zoneNow()), f.get('text'), now());
      } else if (action === 'shares' && m[3]) shares.removeShare(db, site.id, m[3]);
      else if (action === 'shares') {
        const name = f.get('name');
        return settings({ newShare: { name, token: shares.createShare(db, site.id, name) } });
      } else if (action === 'feeds' && m[3]) shares.removeShare(db, site.id, m[3]);
      else if (action === 'feeds') {
        const name = f.get('name');
        return settings({ newFeed: { name, token: shares.createShare(db, site.id, name, 'live') } });
      } else if (action === 'funnels' && m[3]) sites.removeFunnel(db, site.id, m[3]);
      else if (action === 'funnels') sites.addFunnel(db, site.id, f.get('name'), f.get('steps'));
      else if (action === 'paths' && m[3]) sites.removePathRule(db, site.id, m[3]);
      else if (action === 'paths') sites.addPathRule(db, site.id, f.get('kind'), f.get('match'));
      else if (action === 'retention') sites.setRetention(db, site.id, f.get('days'));
      else if (action === 'check') {
        if (!apiLimit.hit('check')) throw new Error('that is a lot of checks: wait a minute');
        return settings({ check: await checkSite(site.domain, { pings, ownHost: req.headers.host, isSite: (d) => !!sites.getSite(db, d) }) });
      } else if (action === 'delete') {
        if (f.get('confirm') !== site.domain) throw new Error(`type ${site.domain} exactly to delete it`);
        sites.removeSite(db, site.domain);
        return redirect(res, '/');
      } else return page(res, 404, 'Not found', views.notFoundPage(), sess);
    } catch (err) {
      return settings({ error: err.message }, 400);
    }
    return redirect(res, `${views.sitePath(site.domain)}/settings?saved=1`);
  }

  function overviewData(params) {
    return overview(db, sites.listSites(db), { periodName: params.get('period'), now: now(), tz: zoneNow() });
  }

  // limit: how long each list is (the dashboard shows 10, an export more).
  function siteData(site, params, limit = 10) {
    const pd = period(params.get('period'), now(), zoneNow(), { from: params.get('from'), to: params.get('to') });
    const filters = q.parseFilters(params);
    const r = { siteId: site.id, from: pd.from, to: pd.to, filters, now: now() };
    const sum = q.summary(db, r);
    const prev = q.summary(db, { ...r, from: pd.prevFrom, to: pd.from });
    const lists = {};
    for (const col of q.COLUMNS) if (col !== 'utm_medium') lists[col] = q.breakdown(db, r, col, limit); // medium isn't shown
    lists.entry = q.visitPages(db, r, 'entry', limit);
    lists.exit = q.visitPages(db, r, 'exit', limit);
    const events = q.customEvents(db, r, Math.max(limit, 20));
    const props = {};
    for (const e of events) props[e.value] = q.eventProps(db, r, e.value, Math.max(limit, 20));
    const goals = q.goals(db, r, sites.listGoals(db, site.id), sum.visitors);
    const funnels = sites.listFunnels(db, site.id).map((f) => ({ ...f, steps: q.funnel(db, r, f) }));
    const annotations = notes.listAnnotations(db, site.id, pd.from, pd.to);
    return { site, waiting: !sites.hasEvents(db, site.id), live: q.live(db, site.id, now()), period: pd, filters, sum, prev, series: q.timeseries(db, r, pd), annotations, lists, events, props, goals, funnels, geo: geo && geo.enabled };
  }

  async function handle(req, res) {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { return send(res, 400, 'bad request', { 'Content-Type': 'text/plain', Connection: 'close' }); }
    const p = url.pathname;
    try {
      if (p === '/healthz') {
        db.prepare('SELECT 1').get();
        return send(res, 200, 'ok', { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      }
      if (files[p] && (req.method === 'GET' || req.method === 'HEAD')) {
        const f = files[p];
        const headers = { 'Content-Type': f.type, 'Cache-Control': f.cache, 'X-Content-Type-Options': 'nosniff' };
        if (p.startsWith('/_tk/')) headers['Access-Control-Allow-Origin'] = '*';
        return send(res, 200, req.method === 'HEAD' ? '' : f.body, headers);
      }
      if (p === '/_tk/ping' && req.method === 'GET') return handlePing(req, res, url);
      if (p === '/_tk/e' || p === '/api/v1/event') return await handleIngest(req, res, url);
      if (p === '/api/v1/stats' || p === '/api/v1/sites') return handleApi(req, res, url);
      if (p === '/api/v1/annotations') return await handleAnnotate(req, res);
      if (p.startsWith('/_tk/')) return send(res, 404, '', INGEST_HEADERS);
      if (p.startsWith('/share/')) return handleShare(req, res, url);
      if (p.startsWith('/live/')) return handleLiveFeed(req, res, url);
      return await handleDashboard(req, res, url);
    } catch (err) {
      if (err instanceof IngestError) {
        const headers = p.startsWith('/static/') ? DASHBOARD_HEADERS : INGEST_HEADERS;
        return send(res, err.status, err.message, { ...headers, 'Content-Type': 'text/plain; charset=utf-8', ...(err.status === 413 ? { Connection: 'close' } : {}) });
      }
      if (req.destroyed && !req.complete) return; // the caller hung up halfway
      // The path of a share link or live feed is a secret, so it isn't logged.
      console.error(`${req.method} ${p.replace(/^\/(share|live)\/.+/, '/$1/…')} failed:`, err.stack || err.message);
      if (!res.headersSent) send(res, 500, 'internal error', { 'Content-Type': 'text/plain' });
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error('request failed:', err.stack || err.message);
      res.destroy();
    });
  });
  server.on('close', () => { ingestLimit.stop(); apiLimit.stop(); });
  return server;
}

// The dashboard's data for one site as the stats API's JSON: counts only, and
// nothing about the site but its domain (the site key stays out).
function statsJson(d) {
  const iso = (t) => new Date(t).toISOString();
  const { path, entry, exit, referrer, country, device, browser, os, utm_source: utmSource, utm_campaign: utmCampaign } = d.lists;
  return {
    site: d.site.domain,
    period: { name: d.period.name, from: iso(d.period.from), to: iso(d.period.to), bucket: d.period.bucket },
    filters: d.filters,
    live: d.live,
    summary: d.sum,
    previous: d.prev,
    series: d.series.map((b) => ({ label: b.label, start: iso(b.start), visitors: b.visitors, pageviews: b.pageviews })),
    pages: path, entryPages: entry, exitPages: exit, referrers: referrer, countries: country,
    devices: device, browsers: browser, os, utmSources: utmSource, utmCampaigns: utmCampaign,
    events: d.events.map((e) => ({ ...e, props: d.props[e.value] })),
    goals: d.goals.map((g) => ({ kind: g.kind, match: g.match, visitors: g.visitors, count: g.count, rate: g.rate })),
    funnels: d.funnels.map((f) => ({ name: f.name, steps: f.steps })),
    annotations: d.annotations.map((a) => ({ ts: iso(a.ts), text: a.text })),
  };
}

module.exports = { createServer };
