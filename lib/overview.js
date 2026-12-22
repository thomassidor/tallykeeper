'use strict';
// The start page: every site at a glance, and a short list of things worth a
// look (a spike, a new referrer, pages that keep hitting the 404 page, a site
// gone quiet). Like the rest of the dashboard it only reads counts.

const q = require('./queries');
const { listGoals } = require('./sites');
const { period } = require('./time');

const OVERVIEW_PERIODS = ['today', '7d', '30d'];
const DAY = 864e5;

// A day is a spike when it has at least SPIKE_MIN visitors and SPIKE_RATIO
// times the median day of the period.
const SPIKE_MIN = 20;
const SPIKE_RATIO = 3;
// A referrer is new when it sent at least NEW_REF_MIN visitors in the period
// and none in the NEW_REF_DAYS before it.
const NEW_REF_MIN = 5;
const NEW_REF_DAYS = 30;
// A not-found path is listed from NOT_FOUND_MIN hits in the period.
const NOT_FOUND_MIN = 3;
// A site that has had events is quiet after QUIET_MS without any.
const QUIET_MS = 2 * DAY;
const MAX_NOTICES = 8;

function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function goalCompletions(db, r, goals, visitors) {
  if (!goals.length) return null;
  return q.goals(db, r, goals, visitors).reduce((n, g) => n + g.visitors, 0);
}

function spike(db, siteId, pd, series) {
  if (pd.bucket !== 'day' || series.length < 3) return null;
  let top = 0;
  for (let i = 1; i < series.length; i++) if (series[i].visitors > series[top].visitors) top = i;
  const day = series[top];
  const usual = median(series.filter((_, i) => i !== top).map((b) => b.visitors));
  if (day.visitors < SPIKE_MIN || day.visitors < SPIKE_RATIO * Math.max(usual, 1)) return null;
  const to = top + 1 < series.length ? series[top + 1].start : pd.to;
  const refs = q.breakdown(db, { siteId, from: day.start, to, filters: {} }, 'referrer', 5);
  const ref = refs.find((x) => x.value !== null) || null;
  return { kind: 'spike', date: day.label, visitors: day.visitors, ratio: usual ? Math.round(day.visitors / usual) : null,
    referrer: ref && ref.value, referrerVisitors: ref && ref.visitors };
}

function newReferrers(db, siteId, pd) {
  const before = pd.from - NEW_REF_DAYS * DAY;
  const hadVisits = db.prepare('SELECT 1 FROM visits WHERE site_id = ? AND start >= ? AND start < ? LIMIT 1').get(siteId, before, pd.from);
  if (!hadVisits) return []; // a new site: every referrer would be new
  return db.prepare(`SELECT v.referrer AS referrer, COUNT(DISTINCT v.visitor) AS visitors FROM visits v
                     WHERE v.site_id = ? AND v.start >= ? AND v.start < ? AND v.referrer IS NOT NULL
                       AND NOT EXISTS (SELECT 1 FROM visits w WHERE w.site_id = v.site_id AND w.referrer = v.referrer
                                       AND w.start >= ? AND w.start < ?)
                     GROUP BY v.referrer HAVING visitors >= ? ORDER BY visitors DESC, referrer LIMIT 2`)
    .all(siteId, pd.from, pd.to, before, pd.from, NEW_REF_MIN)
    .map((x) => ({ kind: 'referrer', referrer: x.referrer, visitors: x.visitors }));
}

function notFound(db, siteId, pd) {
  // The event's own path property, without a trailing slash; else its page.
  return db.prepare(`SELECT COALESCE(CASE WHEN json_extract(props, '$.path') LIKE '/%'
                                          THEN '/' || trim(json_extract(props, '$.path'), '/') END, path) AS missing, COUNT(*) AS hits
                     FROM events WHERE site_id = ? AND name = '404' AND ts >= ? AND ts < ?
                     GROUP BY missing HAVING hits >= ? ORDER BY hits DESC, missing LIMIT 2`)
    .all(siteId, pd.from, pd.to, NOT_FOUND_MIN)
    .map((x) => ({ kind: 'notfound', path: x.missing, hits: x.hits }));
}

function quiet(db, siteId, now) {
  const last = db.prepare('SELECT MAX(ts) AS ts FROM events WHERE site_id = ?').get(siteId).ts;
  if (last === null) return { kind: 'empty' };
  if (now - last >= QUIET_MS) return { kind: 'quiet', days: Math.floor((now - last) / DAY), since: last };
  return null;
}

const ORDER = ['spike', 'referrer', 'notfound', 'quiet', 'empty'];

// { period, totals, prevTotals, live, sites: [...], notices: [...] }
function overview(db, siteList, { periodName, now, tz, maxNotices = MAX_NOTICES }) {
  const pd = period(OVERVIEW_PERIODS.includes(periodName) ? periodName : '7d', now, tz);
  const totals = { visitors: 0, visits: 0, pageviews: 0, goals: 0 };
  const prevTotals = { visitors: 0, visits: 0, pageviews: 0, goals: 0 };
  const notices = [];
  let anyGoals = false;
  let live = 0;

  const sites = siteList.map((site) => {
    const r = { siteId: site.id, from: pd.from, to: pd.to, filters: {}, now };
    const pr = { ...r, from: pd.prevFrom, to: pd.from };
    const sum = q.summary(db, r);
    const prev = q.summary(db, pr);
    const goals = listGoals(db, site.id);
    const completions = goalCompletions(db, r, goals, sum.visitors);
    const prevCompletions = goalCompletions(db, pr, goals, prev.visitors);
    const series = q.timeseries(db, r, pd);
    const siteLive = q.live(db, site.id, now);
    const topPage = q.breakdown(db, r, 'path', 1)[0];
    const topRef = q.breakdown(db, r, 'referrer', 1)[0];

    // The visitor hash covers the site, so visitors on two sites are two visitors anyway.
    for (const [t, s, g] of [[totals, sum, completions], [prevTotals, prev, prevCompletions]]) {
      t.visitors += s.visitors; t.visits += s.visits; t.pageviews += s.pageviews; t.goals += g || 0;
    }
    if (goals.length) anyGoals = true;
    live += siteLive;

    const sp = spike(db, site.id, pd, series);
    // A referrer that explains a spike is said once, with the spike.
    const refs = newReferrers(db, site.id, pd).filter((x) => !sp || x.referrer !== sp.referrer);
    const found = [sp, ...refs, ...notFound(db, site.id, pd), quiet(db, site.id, now)];
    for (const n of found) if (n) notices.push({ ...n, domain: site.domain });

    return { site, sum, prev, goals: completions, prevGoals: prevCompletions, live: siteLive,
      spark: series.map((b) => b.visitors), topPage: topPage ? topPage.value : undefined, topRef: topRef ? topRef.value : undefined };
  });

  sites.sort((a, b) => b.sum.visitors - a.sum.visitors || a.site.domain.localeCompare(b.site.domain));
  notices.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  if (!anyGoals) { totals.goals = null; prevTotals.goals = null; }
  return { period: pd, totals, prevTotals, live, sites, notices: notices.slice(0, maxNotices) };
}

module.exports = { overview, OVERVIEW_PERIODS, median, SPIKE_MIN, NEW_REF_MIN, NOT_FOUND_MIN, QUIET_MS };
