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
  const first = t;
  t = guess - tzOffset(t, tz);
  // Where clocks go forward at midnight, 00:00 doesn't exist and this lands an
  // hour before: the day then starts at the first time it has.
  return tzOffset(t, tz) === guess - t ? t : Math.max(t, first);
}

// y-m-d as YYYY-MM-DD (rolls over like localMidnight).
const isoDay = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

// A chart bucket for each of n local days from y-m-d on.
const dayBuckets = (y, m, d, n, tz) => Array.from({ length: n }, (_, i) => ({ start: localMidnight(y, m, d + i, tz), label: isoDay(y, m, d + i) }));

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

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

// A custom range of whole local days, both ends included: by day up to 92
// days, by month beyond. Returns null when the dates don't make sense.
function customPeriod(fromDate, toDate, tz) {
  const a = DATE.exec(fromDate || '');
  const b = DATE.exec(toDate || '');
  if (!a || !b) return null;
  const [y1, m1, d1] = a.slice(1).map(Number);
  const [y2, m2, d2] = b.slice(1).map(Number);
  const days = Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 864e5) + 1;
  if (!(days >= 1 && days <= 366 * 3)) return null;
  const from = localMidnight(y1, m1, d1, tz);
  const to = localMidnight(y2, m2, d2 + 1, tz);
  const bucket = days <= 92 ? 'day' : 'month';
  let buckets;
  if (bucket === 'day') {
    buckets = dayBuckets(y1, m1, d1, days, tz);
  } else {
    buckets = [{ start: from, label: isoDay(y1, m1, 1).slice(0, 7) }];
    for (let i = 1; ; i++) {
      const start = localMidnight(y1, m1 + i, 1, tz);
      if (start >= to) break;
      buckets.push({ start, label: isoDay(y1, m1 + i, 1).slice(0, 7) });
    }
  }
  const prevFrom = localMidnight(y1, m1, d1 - days, tz);
  const first = isoDay(y1, m1, d1);
  const last = isoDay(y2, m2, d2);
  return { name: 'custom', prevFrom, title: `${first} to ${last}`, fromDate: first, toDate: last, from, to, bucket, buckets };
}

// { from, to, prevFrom, bucket, buckets: [{ start, label }] } for a named period, or
// for name 'custom' with custom = { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }.
// [prevFrom, from) is the period before it: as many whole local days, which is
// not always as many hours, since a day can have 23 or 25.
function period(name, now, tz, custom) {
  if (name === 'custom') {
    const c = custom && customPeriod(custom.from, custom.to, tz);
    if (c) return c;
  }
  if (!Object.hasOwn(PERIODS, name ?? '')) name = '30d';
  const t = localParts(now, tz);
  let buckets = [];
  let from;
  let to;
  let bucket;
  if (name === 'today') {
    bucket = 'hour';
    from = localMidnight(t.y, t.m, t.d, tz);
    to = localMidnight(t.y, t.m, t.d + 1, tz);
    for (let s = from; s < to; s += 3600e3) buckets.push({ start: s, label: `${String(localParts(s, tz).h).padStart(2, '0')}:00` });
  } else if (name === '12mo') {
    bucket = 'month';
    from = localMidnight(t.y, t.m - 11, 1, tz);
    to = localMidnight(t.y, t.m + 1, 1, tz);
    for (let m = t.m - 11; m <= t.m; m++) buckets.push({ start: localMidnight(t.y, m, 1, tz), label: isoDay(t.y, m, 1).slice(0, 7) });
  } else {
    bucket = 'day';
    const n = Number(name.replace('d', ''));
    from = localMidnight(t.y, t.m, t.d - n + 1, tz);
    to = localMidnight(t.y, t.m, t.d + 1, tz);
    buckets = dayBuckets(t.y, t.m, t.d - n + 1, n, tz);
  }
  const a = localParts(from, tz);
  const days = Math.round((to - from) / 864e5);
  return { name, title: PERIODS[name], from, to, prevFrom: localMidnight(a.y, a.m, a.d - days, tz), bucket, buckets };
}

module.exports = { PERIODS, period, customPeriod, localMidnight, localParts, isoDay, isValidTz };
