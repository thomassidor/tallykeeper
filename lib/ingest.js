'use strict';
// Turns one incoming event into one stored row, keeping only what PRIVACY.md
// allows. The IP address and user agent are used here, in memory, to make the
// daily visitor hash and the coarse buckets, and are then dropped.

const { saltFor, visitorHash } = require('./visitor');
const ua = require('./ua');
const { isSpamReferrer } = require('./blocklist');
const { decodePath, redactText, redactPath, redactValue, redactProps, applyPathRules } = require('./redact');
const { tx } = require('./db');

const LIMITS = {
  body: 4096,       // bytes
  name: 64,
  path: 512,
  utm: 100,
  props: 10,        // keys
  propKey: 40,
  propValue: 100,
};

class IngestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function clip(s, n) {
  if (typeof s !== 'string') return null;
  s = s.trim();
  return s ? s.slice(0, n) : null;
}

// '/blog/' and '/blog' are one page: drop trailing slashes, but keep '/'.
function normalizePath(p) {
  if (p == null) return p;
  return p.replace(/\/+$/, '') || '/';
}

function normalizeHost(h) {
  return String(h || '').toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
}

// A page's path as it is stored: without a trailing slash, and with what looks
// like personal data replaced before it is cut to length (half an email address
// wouldn't be recognised).
function cleanPath(p) {
  return clip(redactPath(normalizePath(clip(p, LIMITS.body))), LIMITS.path);
}

// A small flat object of strings, numbers and booleans, with anything that
// looks like personal data replaced (lib/redact.js), and then cut to length.
function cleanProps(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(p)) {
    if (n >= LIMITS.props) break;
    const key = k.trim();
    if (!key) continue;
    if (typeof v === 'string') out[key] = v;
    else if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    else if (typeof v === 'boolean') out[key] = v;
    else continue;
    n++;
  }
  if (!n) return null;
  const clean = {};
  for (const [k, v] of Object.entries(redactProps(out))) clean[k.slice(0, LIMITS.propKey)] = typeof v === 'string' ? v.slice(0, LIMITS.propValue) : v;
  return JSON.stringify(clean);
}

function parseBody(raw) {
  if (Buffer.byteLength(raw) > LIMITS.body) throw new IngestError(413, 'body too large');
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new IngestError(400, 'body must be a JSON object');
  }
}

// A browser event must come from a page on the site (or a subdomain), or from
// the host it was sent to: with the /_tk/ proxy that is the page's own site,
// which may set data-domain. Other web pages can't post into a site's stats.
// No Origin header means no browser said where it came from (curl, old
// browsers): that can be faked anyway, so it isn't refused.
function originAllowed(origin, host, domain) {
  if (origin === undefined) return true;
  let o;
  try { o = new URL(origin); } catch { return false; } // includes 'null'
  if (host && o.host === String(host).toLowerCase()) return true;
  const h = normalizeHost(o.hostname);
  return h === domain || h.endsWith(`.${domain}`);
}

function findSite(db, domain) {
  const d = normalizeHost(domain);
  if (!d) return null;
  return db.prepare('SELECT id, domain FROM sites WHERE domain = ?').get(d) || null;
}

// body: { n: name, u: page URL, r: referrer, d: domain, p: props }
// ctx:  { db, geo, ip, ua, now, origin?, host?, site? }: origin and host are
//       the request's headers, and site is set when the caller already
//       authenticated it (the app API with a site key).
function buildEvent(body, ctx) {
  const name = typeof body.n === 'string' ? clip(redactText(body.n), LIMITS.name) : null;
  if (!name) throw new IngestError(400, 'event name (n) is required');

  if (!ctx.site && ua.isBot(ctx.ua)) return null; // dropped silently

  let url = null;
  if (typeof body.u === 'string') {
    try { url = new URL(body.u); } catch { throw new IngestError(400, 'u must be a URL'); }
    if (!/^https?:$/.test(url.protocol)) throw new IngestError(400, 'u must be http(s)');
  }

  const site = ctx.site || findSite(ctx.db, body.d || (url && url.hostname));
  if (!site) throw new IngestError(404, 'unknown site');
  if (!ctx.site && !originAllowed(ctx.origin, ctx.host, site.domain)) throw new IngestError(403, 'the page is not on this site');

  let path = null;
  if (url) path = cleanPath(decodePath(url.pathname));
  else if (typeof body.path === 'string') path = cleanPath(body.path.split(/[?#]/)[0]);
  if (name === 'pageview' && !path) throw new IngestError(400, 'a pageview needs u');
  const rules = pathRules(ctx.db, site.id);
  const ruled = applyPathRules(path, rules);
  if (ruled.excluded) return null; // a path the site doesn't track
  path = ruled.path;

  let referrer = null;
  if (typeof body.r === 'string' && body.r) {
    try {
      const r = new URL(body.r);
      if (/^https?:$/.test(r.protocol)) referrer = normalizeHost(r.hostname);
    } catch { /* ignore a bad referrer */ }
    // Internal navigation, also on a subdomain that counts as this site.
    if (referrer === site.domain || (url && referrer === normalizeHost(url.hostname))) referrer = null;
  }
  if (isSpamReferrer(referrer)) return null; // referrer spam (lib/blocklist.js), dropped silently

  const q = url ? url.searchParams : new URLSearchParams();
  const buckets = ctx.site ? { browser: null, os: null, device: null } : ua.buckets(ctx.ua);
  const ts = ctx.now;
  const visitor = visitorHash(saltFor(ctx.db, ts), site.id, ctx.ip, ctx.ua);
  const utm = (k) => clip(redactValue(q.get(k)), LIMITS.utm);
  const source = {
    referrer,
    utm_source: utm('utm_source'),
    utm_medium: utm('utm_medium'),
    utm_campaign: utm('utm_campaign'),
  };

  // Within a visit, every event keeps the visit's start and where it came from
  // (the landing page's referrer and UTM tags), so filters work per visit.
  const prev = ctx.db.prepare(`SELECT start, referrer, utm_source, utm_medium, utm_campaign FROM visits
                               WHERE site_id = ? AND visitor = ? AND last > ? ORDER BY start DESC LIMIT 1`)
    .get(site.id, visitor, ts - VISIT_GAP);
  const visit = prev
    ? { session_start: prev.start, referrer: prev.referrer, utm_source: prev.utm_source, utm_medium: prev.utm_medium, utm_campaign: prev.utm_campaign }
    : { session_start: ts, ...source };

  return {
    site_id: site.id,
    ts,
    name,
    path,
    ...visit,
    browser: buckets.browser,
    os: buckets.os,
    device: buckets.device,
    country: ctx.geo ? ctx.geo.country(ctx.ip) : null,
    visitor,
    props: maskPropsPath(cleanProps(body.p), rules),
  };
}

function pathRules(db, siteId) {
  return db.prepare(`SELECT kind, match FROM path_rules WHERE site_id = ? ORDER BY kind = 'exclude' DESC, id`).all(siteId);
}

// A 404 event's props.path counts as one page under the same rules as paths.
function maskPropsPath(json, rules) {
  if (!json || !rules.length) return json;
  const p = JSON.parse(json);
  if (typeof p.path !== 'string') return json;
  p.path = applyPathRules(normalizePath(p.path), rules.filter((r) => r.kind === 'mask')).path;
  return JSON.stringify(p);
}

const VISIT_GAP = 30 * 60e3; // a visit ends after 30 minutes without events

const COLUMNS = ['site_id', 'ts', 'name', 'path', 'referrer', 'utm_source', 'utm_medium',
  'utm_campaign', 'browser', 'os', 'device', 'country', 'visitor', 'props', 'session_start'];

const VISIT_COLUMNS = ['referrer', 'utm_source', 'utm_medium', 'utm_campaign', 'browser', 'os', 'device', 'country'];

// Stores the event and adds it to its visit's row (see migrations/003).
function insertEvent(db, row) {
  const pv = row.name === 'pageview' ? 1 : 0;
  const page = pv ? row.path : null;
  tx(db, () => {
    db.prepare(`INSERT INTO events (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`)
      .run(...COLUMNS.map((c) => row[c] ?? null));
    const updated = db.prepare(`UPDATE visits SET last = MAX(last, ?), pageviews = pageviews + ?, events = events + 1,
                                  entry_path = COALESCE(entry_path, ?), exit_path = COALESCE(?, exit_path)
                                WHERE site_id = ? AND visitor = ? AND start = ?`)
      .run(row.ts, pv, page, page, row.site_id, row.visitor, row.session_start).changes;
    if (!Number(updated)) {
      db.prepare(`INSERT INTO visits (site_id, visitor, start, last, pageviews, events, entry_path, exit_path, ${VISIT_COLUMNS.join(', ')})
                  VALUES (?, ?, ?, ?, ?, 1, ?, ?, ${VISIT_COLUMNS.map(() => '?').join(', ')})`)
        .run(row.site_id, row.visitor, row.session_start, row.ts, pv, page, page, ...VISIT_COLUMNS.map((c) => row[c] ?? null));
    }
  });
}

// An engagement report (see public/script.js): { n: 'engagement', u, d, e: ms
// in use, s: percent scrolled }. It isn't an event of its own: it is added to
// the visitor's latest page view of that page today, and that visit's time.
// Returns true if it was added.
const MAX_ENGAGED = 30 * 60e3; // per report
function engage(body, ctx) {
  if (ctx.site || ua.isBot(ctx.ua)) return false; // browsers only
  if (typeof body.u !== 'string') throw new IngestError(400, 'u is required');
  let url;
  try { url = new URL(body.u); } catch { throw new IngestError(400, 'u must be a URL'); }
  const site = findSite(ctx.db, body.d || url.hostname);
  if (!site) throw new IngestError(404, 'unknown site');
  if (!originAllowed(ctx.origin, ctx.host, site.domain)) throw new IngestError(403, 'the page is not on this site');
  const ruled = applyPathRules(cleanPath(decodePath(url.pathname)), pathRules(ctx.db, site.id));
  if (ruled.excluded || !ruled.path) return false;
  const e = Number.isFinite(body.e) ? Math.min(MAX_ENGAGED, Math.max(0, Math.round(body.e / 1000) * 1000)) : 0;
  const s = Number.isFinite(body.s) ? Math.min(100, Math.max(0, Math.round(body.s / 10) * 10)) : null;
  if (!e && s === null) return false;
  const visitor = visitorHash(saltFor(ctx.db, ctx.now), site.id, ctx.ip, ctx.ua);
  const view = ctx.db.prepare(`SELECT id, session_start FROM events WHERE site_id = ? AND visitor = ? AND ts > ?
                                 AND name = 'pageview' AND path = ? ORDER BY ts DESC LIMIT 1`)
    .get(site.id, visitor, ctx.now - 864e5, ruled.path);
  if (!view) return false;
  tx(ctx.db, () => {
    ctx.db.prepare(`UPDATE events SET engaged = COALESCE(engaged, 0) + ?,
                      scroll = CASE WHEN ? IS NULL THEN scroll ELSE MAX(COALESCE(scroll, 0), ?) END WHERE id = ?`)
      .run(e, s, s, view.id);
    if (e) {
      ctx.db.prepare('UPDATE visits SET engaged = COALESCE(engaged, 0) + ? WHERE site_id = ? AND visitor = ? AND start = ?')
        .run(e, site.id, visitor, view.session_start);
    }
  });
  return true;
}

// Parses, validates and stores. Returns true if stored, false if dropped.
function ingest(raw, ctx) {
  const body = parseBody(raw);
  if (body.n === 'engagement') return engage(body, ctx);
  const row = buildEvent(body, ctx);
  if (!row) return false;
  insertEvent(ctx.db, row);
  return true;
}

module.exports = { VISIT_GAP, ingest, engage, buildEvent, originAllowed, insertEvent, parseBody, findSite, normalizeHost, normalizePath, cleanProps, IngestError, LIMITS };
