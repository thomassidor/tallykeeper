'use strict';
// Alerts: what the start page's "Worth a look" finds (a spike, a new
// referrer, a path that keeps hitting the not-found page, a site gone quiet),
// sent to a webhook once each. Like the dashboard, an alert holds counts,
// host names and paths, never anything about a visitor.

const { overview } = require('./overview');
const { listSites } = require('./sites');
const { notice } = require('./dashboard/views');

const DAY = 864e5;
// A key is forgotten after KEEP_MS, so a referrer or a not-found path that
// comes back after that is sent again.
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
  const sent = db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?');
  const ov = overview(db, listSites(db), { periodName: '7d', now, tz, maxNotices: Infinity });
  const out = [];
  for (const n of ov.notices) {
    const key = alertKey(n);
    if (!key || sent.get(key)) continue;
    const [title, , text, , href] = notice(n, '7d');
    out.push({ key, site: n.domain, kind: n.kind, title, text, url: baseUrl ? baseUrl.replace(/\/+$/, '') + href : null });
  }
  return out;
}

// The webhook's body. JSON has `text` (Slack, Mattermost, Google Chat) and
// `content` (Discord) for chat apps, and `alerts` for anything else.
function body(alerts, format = 'json') {
  const lines = alerts.map((a) => `${a.site}: ${a.title}. ${a.text}${a.url ? ` ${a.url}` : ''}`);
  let text = alerts.length === 1 ? lines[0] : `tallykeeper, ${alerts.length} things worth a look:\n${lines.map((l) => `- ${l}`).join('\n')}`;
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

// Sends what's new in one request and remembers it, but only once the
// webhook has taken it: a failed send is tried again at the next check.
async function check(db, { url, format, now = Date.now(), tz, baseUrl, fetchImpl } = {}) {
  const alerts = pending(db, { now, tz, baseUrl });
  if (!alerts.length) return [];
  await post(url, alerts, { format, fetchImpl });
  const mark = db.prepare('INSERT OR REPLACE INTO alerts_sent (key, ts) VALUES (?, ?)');
  for (const a of alerts) mark.run(a.key, now);
  return alerts;
}

function schedule(db, opts, { everyMs = 3600e3, log = console } = {}) {
  const run = () => check(db, opts).then(
    (sent) => { if (sent.length) log.log(`Sent ${sent.length} alert(s) to the webhook.`); },
    (err) => log.error(`alerts failed: ${err.message}`));
  run();
  const t = setInterval(run, everyMs);
  t.unref();
  return () => clearInterval(t);
}

module.exports = { alertKey, pending, body, post, check, schedule, KEEP_MS };
