'use strict';
// Dashboard periods in the viewer's time zone (default Europe/Copenhagen).
// Times are stored in UTC ms; these helpers find local midnights, with DST.

const fmtCache = new Map();
function fmt(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    }));
  }
  return fmtCache.get(tz);
}

function localParts(ts, tz) {
  const p = {};
  for (const { type, value } of fmt(tz).formatToParts(new Date(ts))) p[type] = Number(value);
  return { y: p.year, m: p.month, d: p.day, h: p.hour, min: p.minute, s: p.second };
}

function tzOffset(ts, tz) {
  const p = localParts(ts, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(ts / 1000) * 1000;
}

// The UTC ms of local midnight on y-m-d (month 1-12; overflowing days/months roll over).
function localMidnight(y, m, d, tz) {
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - tzOffset(guess, tz);
  t = guess - tzOffset(t, tz);
  return t;
}

const PERIODS = {
  today: 'Today',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '12mo': 'Last 12 months',
};

function isValidTz(tz) {
  try { fmt(tz); return true; } catch { return false; }
}

// { from, to, bucket, buckets: [{ start, label }] } for a named period.
function period(name, now, tz) {
  if (!PERIODS[name]) name = '30d';
  const t = localParts(now, tz);
  const buckets = [];
  let from;
  let to;
  let bucket;
  const dayLabel = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
  if (name === 'today') {
    bucket = 'hour';
    from = localMidnight(t.y, t.m, t.d, tz);
    to = localMidnight(t.y, t.m, t.d + 1, tz);
    for (let s = from; s < to; s += 3600e3) buckets.push({ start: s, label: `${String(localParts(s, tz).h).padStart(2, '0')}:00` });
  } else if (name === '12mo') {
    bucket = 'month';
    from = localMidnight(t.y, t.m - 11, 1, tz);
    to = localMidnight(t.y, t.m + 1, 1, tz);
    for (let i = 0; i < 12; i++) {
      const d = new Date(Date.UTC(t.y, t.m - 12 + i, 1));
      buckets.push({ start: localMidnight(t.y, t.m - 11 + i, 1, tz), label: d.toISOString().slice(0, 7) });
    }
  } else {
    bucket = 'day';
    const n = Number(name.replace('d', ''));
    from = localMidnight(t.y, t.m, t.d - n + 1, tz);
    to = localMidnight(t.y, t.m, t.d + 1, tz);
    for (let i = 0; i < n; i++) {
      const d = new Date(Date.UTC(t.y, t.m - 1, t.d - n + 1 + i));
      buckets.push({ start: localMidnight(t.y, t.m, t.d - n + 1 + i, tz), label: dayLabel(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) });
    }
  }
  return { name, title: PERIODS[name], from, to, bucket, buckets };
}

module.exports = { PERIODS, period, localMidnight, localParts, tzOffset, isValidTz };
