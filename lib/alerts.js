'use strict';
// Alerts: what the start page's "Worth a look" finds (a spike, a new
// referrer, a path that keeps hitting the not-found page, a site gone quiet),
// sent to a webhook once each. Like the dashboard, an alert holds counts,
// host names and paths, never anything about a visitor.

const { overview } = require('./overview');
const { listSites } = require('./sites');
const { notice } = require('./dashboard/views');

const DAY = 864e5;
// A key is forgotten KEEP_MS after the finding was last seen, so a referrer or
// a not-found path that comes back after that is sent again.
const KEEP_MS = 30 * DAY;
const MAX_TEXT = 1900; // Discord takes 2,000 characters

// The finding a notice is about, the same from one check to the next.
function alertKey(n) {
  switch (n.kind) {
    case 'spike': return `${n.domain} spike ${n.date}`;
    case 'referrer': return `${n.domain} referrer ${n.referrer}`;
    case 'notfound': return `${n.domain} notfound ${n.path}`;
    case 'quiet': return `${n.domain} quiet ${n.since}`;
    default: return null; // a site with no events yet is no news
  }
}

// The notices of the last 7 days that haven't been sent, as alerts.
function pending(db, { now = Date.now(), tz = 'UTC', baseUrl = '' } = {}) {
  db.prepare('DELETE FROM alerts_sent WHERE ts < ?').run(now - KEEP_MS);
  const seenAgain = db.prepare('UPDATE alerts_sent SET ts = ? WHERE key = ?');
  const ov = overview(db, listSites(db), { periodName: '7d', now, tz, maxNotices: Infinity });
  const out = [];
  for (const n of ov.notices) {
    const key = alertKey(n);
    if (!key || Number(seenAgain.run(now, key).changes)) continue;
    const [title, , text, , href] = notice(n, '7d');
    out.push({ key, site: n.domain, kind: n.kind, title, text, url: baseUrl ? baseUrl.replace(/\/+$/, '') + href : null });
  }
  return out;
}

// The webhook's body. JSON has `text` (Slack, Mattermost, Google Chat) and
// `content` (Discord) for chat apps, and `alerts` for anything else.
function textOf(alerts) {
  const lines = alerts.map((a) => `${a.site}: ${a.title}. ${a.text}${a.url ? ` ${a.url}` : ''}`);
  return alerts.length === 1 ? lines[0] : `tallykeeper, ${alerts.length} things worth a look:\n${lines.map((l) => `- ${l}`).join('\n')}`;
}

function body(alerts, format = 'json') {
  let text = textOf(alerts);
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT - 1)}…`;
  if (format === 'text') return { type: 'text/plain; charset=utf-8', data: text };
  const data = JSON.stringify({ text, content: text,
    alerts: alerts.map(({ site, kind, title, text: t, url }) => ({ site, kind, title, text: t, url })) });
  return { type: 'application/json', data };
}

// A URL with {text} in it, such as Homey's
// https://webhook.homey.app/<id>/tallykeeper?tag={text}, gets the message
// there instead, URL-encoded, by GET: for webhooks that read only the URL.
const URL_TEXT = '{text}';
const MAX_URL_TEXT = 500;

// As many of the alerts, from the first, as the webhook shows in full (at
// least one). The rest go with the next check.
function fitting(alerts, url) {
  const max = url.includes(URL_TEXT) ? MAX_URL_TEXT : MAX_TEXT;
  let n = alerts.length;
  while (n > 1 && textOf(alerts.slice(0, n)).length > max) n--;
  return alerts.slice(0, n);
}

async function post(url, alerts, { format = 'json', fetchImpl = fetch } = {}) {
  if (url.includes(URL_TEXT)) {
    let text = body(alerts, 'text').data;
    if (text.length > MAX_URL_TEXT) text = `${text.slice(0, MAX_URL_TEXT - 1)}…`;
    const res = await fetchImpl(url.split(URL_TEXT).join(encodeURIComponent(text)), { method: 'GET',
      headers: { 'User-Agent': 'tallykeeper' }, redirect: 'error', signal: AbortSignal.timeout(10e3) });
    if (!res.ok) throw new Error(`the webhook answered ${res.status}`);
    return;
  }
  const b = body(alerts, format);
  const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': b.type, 'User-Agent': 'tallykeeper' },
    body: b.data, redirect: 'error', signal: AbortSignal.timeout(10e3) });
  if (!res.ok) throw new Error(`the webhook answered ${res.status}`);
}

// The webhook, set in the dashboard's settings: { url, format, baseUrl,
// lastSent, lastError }, or null when alerts are off.
const get = (db, key) => { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key); return r ? r.value : null; };
const put = (db, key, value) => (value == null || value === ''
  ? db.prepare('DELETE FROM settings WHERE key = ?').run(key)
  : db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, String(value)));

function config(db) {
  const url = get(db, 'alert_webhook');
  return { url, format: get(db, 'alert_format') || 'json', baseUrl: get(db, 'alert_base_url') || '',
    lastSent: Number(get(db, 'alert_last_sent')) || null, lastError: get(db, 'alert_last_error') };
}

// Saves the webhook (an empty URL turns alerts off). baseUrl is the
// dashboard's address, for links in the alerts.
function configure(db, { url, format = 'json', baseUrl = '' }) {
  url = String(url || '').trim();
  if (url) {
    let u;
    try { u = new URL(url.split(URL_TEXT).join('x')); } catch { throw new Error('the webhook must be a full URL, starting with https://'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('the webhook must be an http or https URL');
    if (url.length > 2000) throw new Error('the webhook URL is too long');
  }
  if (!['json', 'text'].includes(format)) throw new Error('the format is JSON or plain text');
  put(db, 'alert_webhook', url);
  put(db, 'alert_format', url ? format : null);
  put(db, 'alert_base_url', url ? baseUrl : null);
  put(db, 'alert_last_error', null);
}

// Before 0.8.0 the webhook was set by TK_ALERT_WEBHOOK (with TK_ALERT_FORMAT
// and TK_DASHBOARD_URL). Copies it into the settings once; after that the
// environment is not read, so clearing the webhook in the dashboard holds.
function adoptEnv(db, env) {
  if (!env.TK_ALERT_WEBHOOK || get(db, 'alert_env_adopted')) return false;
  if (!get(db, 'alert_webhook')) configure(db, { url: env.TK_ALERT_WEBHOOK, format: env.TK_ALERT_FORMAT || 'json', baseUrl: env.TK_DASHBOARD_URL || '' });
  put(db, 'alert_env_adopted', '1');
  return true;
}

// Sends what's new in one request and remembers it, but only once the
// webhook has taken it: a failed send is tried again at the next check.
async function check(db, { now = Date.now(), tz, fetchImpl } = {}) {
  const c = config(db);
  if (!c.url) return [];
  const alerts = fitting(pending(db, { now, tz, baseUrl: c.baseUrl }), c.url);
  if (!alerts.length) return [];
  try {
    await post(c.url, alerts, { format: c.format, fetchImpl });
  } catch (err) {
    put(db, 'alert_last_error', `${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC: ${err.message}`);
    throw err;
  }
  const mark = db.prepare('INSERT OR REPLACE INTO alerts_sent (key, ts) VALUES (?, ?)');
  for (const a of alerts) mark.run(a.key, now);
  put(db, 'alert_last_sent', now);
  put(db, 'alert_last_error', null);
  return alerts;
}

// A test message to the saved webhook. Throws what went wrong.
async function sendTest(db, { fetchImpl } = {}) {
  const c = config(db);
  if (!c.url) throw new Error('set a webhook first');
  await post(c.url, [{ site: 'tallykeeper', kind: 'test', title: 'Test', text: 'Alerts reach this webhook.', url: c.baseUrl || null }],
    { format: c.format, fetchImpl });
}

// Checks every hour; does nothing while no webhook is set.
function schedule(db, opts = {}, { everyMs = 3600e3, log = console } = {}) {
  const run = () => check(db, opts).then(
    (sent) => { if (sent.length) log.log(`Sent ${sent.length} alert(s) to the webhook.`); },
    (err) => log.error(`alerts failed: ${err.message}`));
  run();
  const t = setInterval(run, everyMs);
  t.unref();
  return () => clearInterval(t);
}

module.exports = { alertKey, pending, body, post, config, configure, adoptEnv, check, sendTest, schedule, KEEP_MS };
