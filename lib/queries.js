'use strict';
// The numbers behind the dashboard. All of them are counts over buckets:
// there is no per-visitor view, and there can't be one.

const BREAKDOWNS = {
  path: { pageviewsOnly: true },
  referrer: { pageviewsOnly: true },
  utm_source: { pageviewsOnly: true },
  utm_medium: { pageviewsOnly: true },
  utm_campaign: { pageviewsOnly: true },
  country: { pageviewsOnly: true },
  browser: { pageviewsOnly: true },
  os: { pageviewsOnly: true },
  device: { pageviewsOnly: true },
};

function summary(db, siteId, from, to) {
  const r = db.prepare(`SELECT COUNT(DISTINCT visitor) AS visitors,
                               COALESCE(SUM(name = 'pageview'), 0) AS pageviews,
                               COALESCE(SUM(name <> 'pageview'), 0) AS events
                        FROM events WHERE site_id = ? AND ts >= ? AND ts < ?`).get(siteId, from, to);
  return { visitors: r.visitors, pageviews: r.pageviews, events: r.events };
}

// Visitors and page views per bucket. Unique visitors can't be summed from
// smaller buckets, so this walks the rows once and counts in memory.
function timeseries(db, siteId, p) {
  const starts = p.buckets.map((b) => b.start);
  const out = p.buckets.map((b) => ({ label: b.label, start: b.start, visitors: new Set(), pageviews: 0 }));
  const rows = db.prepare(`SELECT ts, hex(visitor) AS v, name = 'pageview' AS pv FROM events
                           WHERE site_id = ? AND ts >= ? AND ts < ?`).iterate(siteId, p.from, p.to);
  for (const r of rows) {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= r.ts) lo = mid; else hi = mid - 1;
    }
    out[lo].visitors.add(r.v);
    if (r.pv) out[lo].pageviews++;
  }
  return out.map((b) => ({ label: b.label, start: b.start, visitors: b.visitors.size, pageviews: b.pageviews }));
}

function breakdown(db, siteId, from, to, column, limit = 10) {
  if (!BREAKDOWNS[column]) throw new Error(`no breakdown by ${column}`);
  return db.prepare(`SELECT ${column} AS value, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS count
                     FROM events WHERE site_id = ? AND ts >= ? AND ts < ? AND name = 'pageview'
                     GROUP BY ${column} ORDER BY visitors DESC, count DESC, value LIMIT ?`)
    .all(siteId, from, to, limit);
}

function customEvents(db, siteId, from, to, limit = 20) {
  return db.prepare(`SELECT name AS value, COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS count
                     FROM events WHERE site_id = ? AND ts >= ? AND ts < ? AND name <> 'pageview'
                     GROUP BY name ORDER BY count DESC, name LIMIT ?`).all(siteId, from, to, limit);
}

function eventProps(db, siteId, from, to, name, limit = 20) {
  return db.prepare(`SELECT j.key AS key, CAST(j.value AS TEXT) AS value,
                            COUNT(DISTINCT e.visitor) AS visitors, COUNT(*) AS count
                     FROM events e, json_each(e.props) j
                     WHERE e.site_id = ? AND e.ts >= ? AND e.ts < ? AND e.name = ? AND e.props IS NOT NULL
                     GROUP BY j.key, j.value ORDER BY count DESC, key, value LIMIT ?`)
    .all(siteId, from, to, name, limit);
}

// '/blog/*' style patterns to a GLOB with every other special char escaped.
function pathGlob(match) {
  return match.replace(/[[\]?]/g, (c) => `[${c}]`);
}

function goals(db, siteId, from, to, goalList, totalVisitors) {
  return goalList.map((g) => {
    const r = g.kind === 'event'
      ? db.prepare(`SELECT COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS count FROM events
                    WHERE site_id = ? AND ts >= ? AND ts < ? AND name = ?`).get(siteId, from, to, g.match)
      : db.prepare(`SELECT COUNT(DISTINCT visitor) AS visitors, COUNT(*) AS count FROM events
                    WHERE site_id = ? AND ts >= ? AND ts < ? AND name = 'pageview' AND path GLOB ?`)
        .get(siteId, from, to, pathGlob(g.match));
    return { ...g, visitors: r.visitors, count: r.count, rate: totalVisitors ? r.visitors / totalVisitors : 0 };
  });
}

module.exports = { summary, timeseries, breakdown, customEvents, eventProps, goals, pathGlob, BREAKDOWNS };
