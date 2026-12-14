'use strict';
// The dashboard's numbers as one CSV file: the same period and filters, with
// longer lists. Like the dashboard, it holds counts only: no row is a visitor.

const COLUMNS = ['list', 'value', 'visitors', 'count', 'count_of'];

// A cell, quoted when needed. A value that a spreadsheet would run as a
// formula (=, +, -, @, tab, CR) gets a leading ' — page paths come from
// visitors' URLs, so they can't be trusted.
function cell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const LISTS = [
  ['pages', 'path', 'pageviews'],
  ['entry pages', 'entry', 'visits'],
  ['exit pages', 'exit', 'visits'],
  ['referrers', 'referrer', 'pageviews'],
  ['countries', 'country', 'pageviews'],
  ['devices', 'device', 'pageviews'],
  ['browsers', 'browser', 'pageviews'],
  ['operating systems', 'os', 'pageviews'],
  ['utm sources', 'utm_source', 'pageviews'],
  ['utm campaigns', 'utm_campaign', 'pageviews'],
];

function toCsv(d) {
  const rows = [COLUMNS];
  const add = (...r) => rows.push(r);
  const { sum } = d;
  add('period', `${new Date(d.period.from).toISOString()} to ${new Date(d.period.to).toISOString()}`, null, null, null);
  for (const [k, v] of Object.entries(d.filters)) add('filter', `${k}=${v ?? '(none)'}`, null, null, null);
  add('summary', 'unique visitors', sum.visitors, null, null);
  add('summary', 'visits', null, sum.visits, 'visits');
  add('summary', 'page views', null, sum.pageviews, 'pageviews');
  add('summary', 'custom events', null, sum.events, 'events');
  add('summary', 'bounce rate', null, Math.round(sum.bounceRate * 1000) / 10, 'percent');
  add('summary', 'visit duration', null, Math.round(sum.visitDuration / 1000), 'seconds');
  if (sum.engagedTime != null) add('summary', 'engaged time', null, Math.round(sum.engagedTime / 1000), 'seconds');
  for (const b of d.series) add('chart', b.label, b.visitors, b.pageviews, 'pageviews');
  for (const [name, key, of] of LISTS) {
    for (const r of d.lists[key] || []) add(name, r.value, r.visitors, of === 'visits' ? r.visits : r.count, of);
  }
  for (const r of d.lists.path || []) {
    if (r.time != null) add('page time', r.value, null, Math.round(r.time / 1000), 'seconds');
    if (r.scroll != null) add('page scroll', r.value, null, Math.round(r.scroll), 'percent');
  }
  for (const e of d.events) {
    add('custom events', e.value, e.visitors, e.count, 'events');
    for (const p of d.props[e.value] || []) add('event properties', `${e.value}: ${p.key}=${p.value}`, p.visitors, p.count, 'events');
  }
  for (const g of d.goals) add('goals', `${g.kind}: ${g.match}`, g.visitors, Math.round(g.rate * 1000) / 10, 'percent of visitors');
  for (const a of d.annotations || []) add('annotation', `${new Date(a.ts).toISOString()} ${a.text}`, null, null, null);
  for (const f of d.funnels || []) {
    f.steps.forEach((x, i) => add('funnel', `${f.name}: ${i + 1}. ${x.kind}: ${x.match}`, x.visitors, Math.round(x.rate * 1000) / 10, 'percent of step 1'));
  }
  return `${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

module.exports = { toCsv, cell };
