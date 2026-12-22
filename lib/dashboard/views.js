'use strict';
// The dashboard pages, rendered on the server. Only /static/app.js runs in the
// browser, and only to add the chart's hover readout.

const { html, raw, esc, compact } = require('./html');
const { PERIODS, localParts, isoDay } = require('../time');
const { SCOPES } = require('../tokens');

function csrfField(csrf) {
  return html`<input type="hidden" name="_csrf" value="${csrf}">`;
}

const errorLine = (error) => (error ? html`<p class="error" role="alert">${error}</p>` : '');

const num = (v) => v.toLocaleString('en-US');

const sitePath = (domain) => `/sites/${encodeURIComponent(domain)}`;

function loginPage({ error, setup, needsHttps }) {
  return html`
<section class="card narrow login">
  <img class="mark" src="/static/mark.svg" alt="" width="64" height="64">
  <h1>tallykeeper</h1>
  <p class="tagline">You keep the tally. Your visitors keep their privacy.</p>
  ${errorLine(error)}
  ${needsHttps ? html`<p class="warn" data-needs-https hidden>This page is open without HTTPS, so logging in won't work. Open it at its
  <code>https://</code> address. On a home network without HTTPS, start tallykeeper with <code>TK_INSECURE_COOKIES=1</code>.</p>` : ''}
  ${setup ? html`<p class="note">No one has a password yet. Sign in once with the setup code the server printed in its log, then choose a password.
  With Docker, this shows the log:</p>
  <pre><code>docker compose logs tallykeeper</code></pre>
  <form method="post" action="/login" class="stack">
    <label>Setup code <input name="code" autocomplete="one-time-code" autocapitalize="none" required spellcheck="false"></label>
    <button>Continue</button>
  </form>` : html`<form method="post" action="/login" class="stack">
    <label>Username <input name="username" autocomplete="username" required value="admin"></label>
    <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
    <button>Log in</button>
  </form>
  <div class="passkey" data-passkey-login hidden>
    <button type="button" class="secondary">Log in with a passkey</button>
    <p class="error" role="alert" hidden></p>
  </div>`}
</section>`;
}

// guess: nobody has chosen a time zone yet, so /static/app.js picks the browser's.
const zoneSelect = (zones, zone, guess = false) => html`<select name="tz"${raw(guess ? ' data-guess-zone' : '')}>${(zones.includes(zone) ? zones : [zone, ...zones]).map((z) =>
  html`<option${raw(z === zone ? ' selected' : '')}>${z}</option>`)}</select>`;

// After a setup code: the admin chooses their password.
function setupPage({ login, csrf, min, error, zones, zone, guess }) {
  return html`
<section class="card narrow login">
  <img class="mark" src="/static/mark.svg" alt="" width="64" height="64">
  <h1>Choose a password</h1>
  <p class="note">You'll log in as <strong>${login}</strong>, with this password or a passkey you add in the settings.</p>
  ${errorLine(error)}
  <form method="post" action="/setup" class="stack">
    ${csrfField(csrf)}
    <input type="hidden" name="username" autocomplete="username" value="${login}">
    <label>Password <input name="password" type="password" autocomplete="new-password" minlength="${String(min)}" required></label>
    <label>Once more <input name="again" type="password" autocomplete="new-password" minlength="${String(min)}" required></label>
    <p class="note">At least ${String(min)} characters.</p>
    ${zones ? html`<label>Time zone, for where a day begins ${zoneSelect(zones, zone, guess)}</label>` : ''}
    <button>Save and continue</button>
  </form>
</section>`;
}

const OVERVIEW_LABELS = { today: 'Today', '7d': '7 days', '30d': '30 days' };
const OVERVIEW_TITLES = {
  today: 'Today so far, compared with yesterday',
  '7d': 'The last 7 days, compared with the 7 days before',
  '30d': 'The last 30 days, compared with the 30 days before',
};

// A small line of visitors per bucket, drawn in a 300 by 56 box that stretches to the card.
function sparkline(values, domain) {
  const max = Math.max(1, ...values);
  const x = (i) => (values.length === 1 ? 150 : (i * 300) / (values.length - 1)).toFixed(1);
  const y = (v) => (54 - (v / max) * 48).toFixed(1);
  const pts = values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
  return raw(`<svg class="spark" viewBox="0 0 300 56" preserveAspectRatio="none" role="img" aria-label="${esc(`Visitors over the period on ${domain}`)}">`
    + `<line class="base" x1="0" x2="300" y1="55" y2="55"/>`
    + `<polygon class="area" points="0,55 ${pts} 300,55"/><polyline class="line" points="${pts}"/></svg>`);
}

const dayName = (label) => new Date(`${label}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });

// One line of "Worth a look": [tag, class, text, link text, href].
function notice(n, periodName) {
  const settings = `${sitePath(n.domain)}/settings`;
  const state = { period: periodName, filters: {} };
  switch (n.kind) {
    case 'spike': {
      const day = { period: 'custom', fromDate: n.date, toDate: n.date, filters: {} };
      const times = n.ratio ? `, ${n.ratio}× a usual day` : '';
      return n.referrer
        ? ['Spike', 'spike', `${n.referrer} sent ${num(n.referrerVisitors)} of ${num(n.visitors)} visitors on ${dayName(n.date)}${times}.`,
          'See those visits', siteUrl(n.domain, day, { filters: { referrer: n.referrer } })]
        : ['Spike', 'spike', `${num(n.visitors)} visitors on ${dayName(n.date)}${times}.`, 'See that day', siteUrl(n.domain, day)];
    }
    case 'referrer':
      return ['New referrer', 'ref', `${n.referrer} sent visitors for the first time in a month: ${num(n.visitors)} in this period.`,
        'Filter by it', siteUrl(n.domain, state, { filters: { referrer: n.referrer } })];
    case 'notfound':
      return ['Not found', 'notfound', `${n.path ?? '(no path)'} showed the not-found page ${num(n.hits)} times. An old link or a missing redirect?`,
        'See the events', `${siteUrl(n.domain, state)}#events`];
    case 'quiet':
      return ['Quiet', 'quiet', `No events for ${n.days} days. Is the tracker still on the pages?`, 'Check the snippet', settings];
    default:
      return ['No data', 'quiet', 'No events yet. Add the tracking snippet to its pages.', 'Get the snippet', settings];
  }
}

function siteCard(s) {
  const bounce = s.sum.visits ? `${Math.round(s.sum.bounceRate * 100)}%` : '–';
  return html`
<a class="sitecard" href="${sitePath(s.site.domain)}">
  <div class="sitehead">
    <h2>${s.site.domain}</h2>
    <span class="live${s.live ? '' : ' zero'}" data-live-site="${s.site.domain}"><i class="pulse" aria-hidden="true"></i><b>${String(s.live)}</b> now</span>
  </div>
  <div class="big"><span class="value">${compact(s.sum.visitors)}</span> <span class="unit">visitors</span> ${delta(s.sum.visitors, s.prev.visitors)}</div>
  ${sparkline(s.spark, s.site.domain)}
  <dl class="stats">
    <div><dt>Page views</dt><dd>${compact(s.sum.pageviews)}</dd></div>
    <div><dt>Bounce</dt><dd>${bounce}</dd></div>
    <div><dt>Goals</dt><dd>${s.goals === null ? '–' : compact(s.goals)}</dd></div>
  </dl>
  <dl class="tops">
    <div><dt>Top page</dt><dd><code>${s.topPage === undefined ? '–' : (s.topPage ?? '(none)')}</code></dd></div>
    <div><dt>Top referrer</dt><dd>${s.topRef === undefined ? '–' : (s.topRef ?? 'Direct / none')}</dd></div>
  </dl>
</a>`;
}

function sitesPage({ ov, csrf, error }) {
  const { period, totals, prevTotals, sites, notices } = ov;
  const nav = html`<nav class="filters" aria-label="Period">${Object.entries(OVERVIEW_LABELS).map(([k, label]) =>
    html`<a href="/?period=${k}"${raw(k === period.name ? ' aria-current="true"' : '')}>${label}</a>`)}</nav>`;
  return html`
<div class="head">
  <div><h1>All sites</h1><p class="note">${OVERVIEW_TITLES[period.name]}.</p></div>
  ${sites.length ? html`<span class="live${ov.live ? '' : ' zero'}" data-live="/live" data-one=" visitor on your sites now" data-many=" visitors on your sites now"
    title="Visitors with an event in the last 5 minutes" aria-live="polite"><i class="pulse" aria-hidden="true"></i><b>${String(ov.live)}</b> ${ov.live === 1 ? 'visitor' : 'visitors'} on your sites now</span>` : ''}
</div>
${sites.length ? html`
${nav}
<section class="tiles" aria-label="All sites together">
  ${tile('Visitors', totals.visitors, prevTotals.visitors)}
  ${tile('Visits', totals.visits, prevTotals.visits)}
  ${tile('Page views', totals.pageviews, prevTotals.pageviews)}
  ${totals.goals === null ? '' : tile('Goal completions', totals.goals, prevTotals.goals)}
</section>
<section class="card" aria-labelledby="attention">
  <h2 id="attention">Worth a look</h2>
  ${notices.length ? html`<ul class="notices">${notices.map((n) => {
    const [tag, cls, text, linkText, href] = notice(n, period.name);
    return html`<li><span class="tag ${cls}">${tag}</span><span class="text">${text} <a href="${href}">${linkText}</a></span><span class="where">${n.domain}</span></li>`;
  })}</ul>` : html`<p class="note">Nothing unusual in this period.</p>`}
</section>
<section class="sitecards" aria-label="Sites">${sites.map(siteCard)}</section>`
    : html`<section class="card"><p class="note">Welcome. Add the first site to count below, and the next page shows what to put on it.</p></section>`}
<section class="card add" id="add">
  <div class="grow"><h2>Add a site</h2>
    <p class="note">Its settings then show what to put on the site, and tell you when the first visit arrives.</p></div>
  ${errorLine(error)}
  <form method="post" action="/sites" class="row">
    ${csrfField(csrf)}
    <label class="grow">Domain <input name="domain" placeholder="example.com" required></label>
    <button>Add</button>
  </form>
</section>`;
}

const FILTER_NAMES = {
  path: 'Page', referrer: 'Referrer', utm_source: 'UTM source', utm_medium: 'UTM medium', utm_campaign: 'UTM campaign',
  country: 'Country', browser: 'Browser', os: 'OS', device: 'Device',
};

// The dashboard URL for a state { period, fromDate, toDate, filters }, with
// changes applied. base is the page's path: /sites/<domain>, or a share link's.
function urlAt(base, state, changes = {}) {
  const st = { ...state, ...changes, filters: { ...state.filters, ...(changes.filters || {}) } };
  const q = new URLSearchParams();
  q.set('period', st.period);
  if (st.period === 'custom') { q.set('from', st.fromDate); q.set('to', st.toDate); }
  for (const [k, v] of Object.entries(st.filters)) if (v !== undefined) q.set(`f.${k}`, v ?? '');
  return `${base}?${q}`;
}

const siteUrl = (domain, state, changes) => urlAt(sitePath(domain), state, changes);

function periodNav(base, state, period) {
  const hidden = Object.entries(state.filters).map(([k, v]) => html`<input type="hidden" name="f.${k}" value="${v ?? ''}">`);
  return html`<nav class="filters" aria-label="Period">${Object.entries(PERIODS).map(([k, label]) =>
    html`<a href="${urlAt(base, state, { period: k })}"${raw(k === state.period ? ' aria-current="true"' : '')}>${label}</a>`)}
  <details class="custom"${raw(state.period === 'custom' ? ' open' : '')}>
    <summary${raw(state.period === 'custom' ? ' aria-current="true"' : '')}>Custom</summary>
    <form method="get" action="${base}" class="row">
      <input type="hidden" name="period" value="custom">${hidden}
      <label><span>From</span> <input type="date" name="from" required value="${period.fromDate || ''}"></label>
      <label><span>To</span> <input type="date" name="to" required value="${period.toDate || ''}"></label>
      <button>Show</button>
    </form>
  </details></nav>`;
}

function filterChips(base, state, labels) {
  const active = Object.entries(state.filters);
  if (!active.length) return '';
  return html`<nav class="chips" aria-label="Active filters">${active.map(([k, v]) => html`
    <a class="chip" href="${urlAt(base, state, { filters: { [k]: undefined } })}" title="Remove this filter">
      ${FILTER_NAMES[k]} is <b>${(labels[k] || ((x) => x))(v)}</b> <span aria-hidden="true">×</span></a>`)}
    ${active.length > 1 ? html`<a href="${urlAt(base, { ...state, filters: {} })}">Clear all</a>` : ''}</nav>`;
}

// downIsGood: for bounce rate, where fewer is better.
function delta(now, before, downIsGood = false) {
  if (!before || now == null) return '';
  const pct = Math.round(((now - before) / before) * 100);
  const dir = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
  const good = dir === 'flat' ? 'flat' : ((dir === 'up') !== downIsGood ? 'good' : 'bad');
  const sign = pct > 0 ? '+' : '';
  return html`<span class="delta ${good}">${dir === 'up' ? '▲' : dir === 'down' ? '▼' : '='} ${sign}${pct}%</span>`;
}

function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

function tile(label, value, before, { format = compact, downIsGood = false } = {}) {
  return html`<div class="tile"><div class="label">${label}</div><div class="value">${format(value)}</div>${delta(value, before, downIsGood)}</div>`;
}

// Nice round y-axis ticks from 0 up past max.
function ticks(max) {
  if (max <= 0) return [0, 1];
  const rough = max / 4;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rough && (s >= 1));
  const out = [];
  for (let v = 0; v < max + step; v += step) out.push(v);
  return out;
}

const SERIES = [
  { key: 'visitors', label: 'Visitors', cls: 's1' },
  { key: 'pageviews', label: 'Page views', cls: 's2' },
];

// Annotations grouped by the chart bucket they fall in: { index: [text] }.
function notesByBucket(series, annotations) {
  const out = {};
  for (const a of annotations) {
    let i = -1;
    for (let k = 0; k < series.length && series[k].start <= a.ts; k++) i = k;
    if (i >= 0) (out[i] = out[i] || []).push(a.text);
  }
  return out;
}

function chart(series, bucket, annotations = []) {
  const W = 960;
  const H = 260;
  const m = { l: 48, r: 16, t: 12, b: 28 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const max = Math.max(0, ...series.map((p) => Math.max(p.visitors, p.pageviews)));
  const ys = ticks(max);
  const top = ys[ys.length - 1];
  const x = (i) => m.l + (series.length === 1 ? iw / 2 : (i * iw) / (series.length - 1));
  const y = (v) => m.t + ih - (v / top) * ih;
  const every = Math.ceil(series.length / 8);
  const fmtLabel = (l) => (bucket === 'day' ? l.slice(5) : l);

  const grid = ys.map((v) => `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`
    + `<text class="tick" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${esc(compact(v))}</text>`).join('');
  const last = series.length - 1;
  const xlabels = series.map((p, i) => ((i % every === 0 && last - i >= every * 0.6) || i === last)
    ? `<text class="tick" x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(fmtLabel(p.label))}</text>` : '').join('');
  const lines = SERIES.map((s) => {
    const pts = series.map((p, i) => `${x(i).toFixed(1)},${y(p[s.key]).toFixed(1)}`).join(' ');
    const area = s.key === 'visitors'
      ? `<polygon class="area ${s.cls}" points="${x(0)},${y(0)} ${pts} ${x(series.length - 1)},${y(0)}"/>` : '';
    return `${area}<polyline class="line ${s.cls}" points="${pts}"/>`;
  }).join('');
  const notes = notesByBucket(series, annotations);
  const marks = Object.keys(notes).map((i) => `<line class="note-line" x1="${x(+i)}" x2="${x(+i)}" y1="${m.t}" y2="${m.t + ih}"/>`
    + `<path class="note-mark" d="M${x(+i) - 5},${m.t - 2} h10 l-5,7 z"><title>${esc(notes[i].join(' · '))}</title></path>`).join('');
  const data = JSON.stringify({ W, notes, labels: series.map((p) => p.label),
    xs: series.map((_, i) => x(i)), series: SERIES.map((s) => ({ label: s.label, cls: s.cls, values: series.map((p) => p[s.key]), ys: series.map((p) => y(p[s.key])) })) });

  return raw(`
<figure class="chart" data-chart>
  <figcaption>
    <span class="legend">${SERIES.map((s) => `<span><i class="key ${s.cls}"></i>${s.label}</span>`).join('')}</span>
  </figcaption>
  <div class="plot">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Visitors and page views over time">
      ${grid}<line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>${xlabels}${marks}${lines}
      <line class="crosshair" y1="${m.t}" y2="${m.t + ih}" x1="0" x2="0" visibility="hidden"/>
      ${SERIES.map((s) => `<circle class="dot ${s.cls}" r="4" visibility="hidden"/>`).join('')}
      <rect class="hit" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}" tabindex="0" aria-label="Chart readout, use left and right arrow keys"/>
    </svg>
    <div class="tooltip" hidden></div>
  </div>
  <script type="application/json">${data.replace(/</g, '\\u003c')}</script>
  <details class="table-view">
    <summary>Show as table</summary>
    <table><thead><tr><th>Period</th><th class="num">Visitors</th><th class="num">Page views</th>${annotations.length ? '<th>Notes</th>' : ''}</tr></thead>
    <tbody>${series.map((p, i) => `<tr><td>${esc(p.label)}</td><td class="num">${num(p.visitors)}</td><td class="num">${num(p.pageviews)}</td>${annotations.length ? `<td>${esc((notes[i] || []).join(' · '))}</td>` : ''}</tr>`).join('')}</tbody></table>
  </details>
  ${annotations.length ? `<ul class="notes">${Object.keys(notes).map((i) => `<li><span class="when">${esc(fmtLabel(series[i].label))}</span> ${esc(notes[i].join(' · '))}</li>`).join('')}</ul>` : ''}
</figure>`);
}

// A list with thin proportional bars behind each row. With filter (a column
// name) and link (a function from value to URL), each name filters by itself.
// extra: more columns after the value, as [{ label, cell: (row) => text }].
function list(title, rows, { empty = 'Nothing yet', label = (v) => v, valueKey = 'visitors', valueLabel = 'Visitors', link = null, extra = [] } = {}) {
  const max = Math.max(1, ...rows.map((r) => r[valueKey]));
  return html`
<section class="card list${extra.length ? ' multi' : ''}">
  <h3>${title}</h3>
  ${rows.length ? html`
  <table>
    <thead><tr><th>${title}</th><th class="num">${valueLabel}</th>${extra.map((x) => html`<th class="num">${x.label}</th>`)}</tr></thead>
    <tbody>${rows.map((r) => html`
      <tr><td><span class="bar" data-w="${((r[valueKey] / max) * 100).toFixed(1)}"></span>${link
        ? html`<a class="name" href="${link(r.value)}" title="Filter by this">${label(r.value)}</a>`
        : html`<span class="name">${label(r.value)}</span>`}</td>
          <td class="num">${num(r[valueKey])}</td>${extra.map((x) => html`<td class="num">${x.cell(r)}</td>`)}</tr>`)}</tbody>
  </table>` : html`<p class="note">${empty}</p>`}
</section>`;
}

// Average time in use and scroll depth of a page, or a dash before any report.
const PAGE_EXTRA = [
  { label: 'Time', cell: (r) => (r.time == null ? '–' : duration(r.time)) },
  { label: 'Scroll', cell: (r) => (r.scroll == null ? '–' : `${Math.round(r.scroll)}%`) },
];

// d.share: the page is a share link's, at d.base. It is read-only: no live
// count, no export, no way to the settings.
function sitePage(d) {
  const { site, period, filters, sum, prev, series, lists, events, props, goals, funnels = [], share = false } = d;
  const base = d.base || sitePath(site.domain);
  const dir = (v) => v ?? 'Direct / none';
  const unk = (v) => v ?? 'Unknown';
  const none = (v) => v ?? '(none)';
  const state = { period: period.name, fromDate: period.fromDate, toDate: period.toDate, filters };
  const by = (col) => (v) => urlAt(base, state, { filters: { [col]: v } });
  const labels = { referrer: dir, country: unk, device: unk, browser: unk, os: unk, utm_source: none, utm_medium: none, utm_campaign: none };
  const prevName = period.name === 'custom' ? 'period of the same length before it' : period.title.toLowerCase().replace('last ', '');
  return html`
<div class="head">
  <h1>${site.domain}</h1>
  ${share ? '' : html`<span class="live${d.live ? '' : ' zero'}" data-live="${base}/live" title="Visitors with an event in the last 5 minutes" aria-live="polite"><i class="pulse" aria-hidden="true"></i><b>${String(d.live ?? 0)}</b> ${d.live === 1 ? 'visitor' : 'visitors'} now</span>
  <span class="actions"><a href="${urlAt(base, state).replace('?', '/export.csv?')}" download>Export CSV</a>
    <a href="${base}/settings">Settings</a></span>`}
</div>
${d.waiting && !share ? html`<p class="card">No visits yet. <a href="${base}/settings">See what the site needs, and check it</a>.</p>` : ''}
${periodNav(base, state, period)}
${filterChips(base, state, labels)}
<section class="tiles">
  ${tile('Unique visitors', sum.visitors, prev.visitors)}
  ${tile('Visits', sum.visits, prev.visits)}
  ${tile('Page views', sum.pageviews, prev.pageviews)}
  ${tile('Bounce rate', sum.bounceRate, prev.bounceRate, { format: (v) => `${Math.round(v * 100)}%`, downIsGood: true })}
  ${tile('Visit duration', sum.visitDuration, prev.visitDuration, { format: duration })}
  ${tile('Engaged time', sum.engagedTime, prev.engagedTime, { format: (v) => (v == null ? '–' : duration(v)) })}
  ${tile('Custom events', sum.events, prev.events)}
</section>
<section class="card">${chart(series, period.bucket, d.annotations || [])}</section>
<p class="note small">Unique visitors are counted per day, so a person who visits on two days counts twice. A visit ends after
  30 minutes without activity; a bounce is a visit with one page view and nothing else. Engaged time is the time a visit's
  pages were shown and in use; a page's time and scroll depth are averages over its views. Changes are against the previous ${prevName}.</p>
<div class="grid2">
  ${list('Pages', lists.path, { link: by('path'), extra: PAGE_EXTRA })}
  ${list('Entry pages', lists.entry, { valueKey: 'visits', valueLabel: 'Visits', link: by('path') })}
  ${list('Exit pages', lists.exit, { valueKey: 'visits', valueLabel: 'Visits', link: by('path') })}
  ${list('Referrers', lists.referrer, { label: dir, link: by('referrer') })}
  ${list('Countries', lists.country, { label: unk, link: by('country'), empty: d.geo ? 'Nothing yet' : 'Country lookup is off (no GeoIP file)' })}
  ${list('Devices', lists.device, { label: unk, link: by('device') })}
  ${list('Browsers', lists.browser, { label: unk, link: by('browser') })}
  ${list('Operating systems', lists.os, { label: unk, link: by('os') })}
  ${list('UTM sources', lists.utm_source, { label: none, link: by('utm_source') })}
  ${list('UTM campaigns', lists.utm_campaign, { label: none, link: by('utm_campaign') })}
</div>
<section class="card list multi" id="events">
  <h3>Custom events</h3>
  ${events.length ? html`
  <table>
    <thead><tr><th>Event</th><th class="num">Visitors</th><th class="num">Count</th></tr></thead>
    <tbody>${events.map((e) => html`
      <tr><td>${props[e.value] && props[e.value].length ? html`<details><summary>${e.value}</summary>
        <table class="props"><tbody>${props[e.value].map((p) => html`<tr><td><code>${p.key}</code> = ${p.value}</td><td class="num">${num(p.count)}</td></tr>`)}</tbody></table>
        </details>` : e.value}</td>
        <td class="num">${num(e.visitors)}</td><td class="num">${num(e.count)}</td></tr>`)}</tbody>
  </table>` : html`<p class="note">No custom events in this period.</p>`}
</section>
<section class="card list multi">
  <h3>Goals</h3>
  ${goals.length ? html`
  <table>
    <thead><tr><th>Goal</th><th class="num">Visitors</th><th class="num">Conversion</th></tr></thead>
    <tbody>${goals.map((g) => html`<tr><td>${g.kind === 'event' ? 'Event' : 'Visit'} <code>${g.match}</code></td>
      <td class="num">${num(g.visitors)}</td><td class="num">${(g.rate * 100).toFixed(1)}%</td></tr>`)}</tbody>
  </table>` : share ? html`<p class="note">No goals yet.</p>` : html`<p class="note">No goals yet. Add them in <a href="${base}/settings">settings</a>.</p>`}
</section>
${funnels.map(funnelCard)}`;
}

const stepLabel = (x) => html`${x.kind === 'event' ? 'Event' : 'Page'} <code>${x.match}</code>`;

// A funnel: each step's visitors, as a bar against the first step.
function funnelCard(f) {
  return html`
<section class="card list multi funnel">
  <h3>Funnel: ${f.name}</h3>
  <table>
    <thead><tr><th>Step</th><th class="num">Visitors</th><th class="num">Of step 1</th><th class="num">Dropped</th></tr></thead>
    <tbody>${f.steps.map((x, i) => html`
      <tr><td><span class="bar" data-w="${(x.rate * 100).toFixed(1)}"></span><span class="name">${String(i + 1)}. ${stepLabel(x)}</span></td>
        <td class="num">${num(x.visitors)}</td>
        <td class="num">${i ? `${(x.rate * 100).toFixed(1)}%` : ''}</td>
        <td class="num">${i ? `${(x.dropoff * 100).toFixed(1)}%` : ''}</td></tr>`)}</tbody>
  </table>
  <p class="note small">Visitors who took these steps in this order within one visit, with anything in between.</p>
</section>`;
}

const snippet = (src = '/_tk/script.js') => `<script defer src="${src}" data-outbound data-downloads></script>`;

// What a site's web server needs to forward /_tk/* to the dashboard's address.
// The key lets tallykeeper believe the visitor's address that comes with it.
function caddyForward(origin, key) {
  return `handle /_tk/* {
	log_skip
	reverse_proxy ${origin} {
		header_up Host {upstream_hostport}
		header_up X-Site-Key ${key}
		header_up X-Tk-Visitor {client_ip}
	}
}`;
}

function nginxForward(origin, key) {
  return `location /_tk/ {
	access_log off;
	proxy_pass ${origin};${origin.startsWith('https:') ? '\n\tproxy_ssl_server_name on;' : ''}
	proxy_set_header X-Site-Key ${key};
	proxy_set_header X-Tk-Visitor $remote_addr;
}`;
}

// The steps that make a site count, and the check that says what is missing.
function trackingCard({ site, base, origin, csrf, waiting, check }) {
  const step = (title, body) => html`<li><h3>${title}</h3>${body}</li>`;
  return html`<section class="card${waiting ? ' created' : ''}" id="tracking">
  <h2>${waiting ? `Start counting ${site.domain}` : 'Tracking'}</h2>
  <ol class="steps">
  ${step('Forward /_tk/ to tallykeeper', html`<p>Add this to ${site.domain} in its web server's configuration, and reload it. The tracker then comes from the site's own address.</p>
    <details open><summary>Caddy</summary><pre><code>${caddyForward(origin, site.api_key)}</code></pre>
      <p class="note">If the site has <code>try_files</code>, put that and its <code>file_server</code> inside <code>handle { … }</code>, or they answer first.</p></details>
    <details><summary>nginx</summary><pre><code>${nginxForward(origin, site.api_key)}</code></pre></details>
    <details><summary>The site's host can't forward</summary><p>Skip this step, and use this snippet in the next one instead. It loads the tracker straight from here,
      so a site with a Content-Security-Policy has to allow <code>${origin}</code> under <code>script-src</code> and <code>connect-src</code>.</p>
      <pre><code>${snippet(`${origin}/_tk/script.js`)}</code></pre></details>`)}
  ${step('Add the snippet', html`<p>Put this in every page's <code>&lt;head&gt;</code>, and publish the site.</p><pre><code>${snippet()}</code></pre>`)}
  ${step('Visit the site', html`${waiting ? html`<p data-waiting="${base}/live" role="status">Waiting for the first visit. Open <a href="https://${site.domain}/" target="_blank" rel="noopener">${site.domain}</a> in a browser without an ad blocker, and it shows here.</p>
    <p data-counted hidden><b>The first visit is counted.</b> <a class="btn" href="${base}">Open the dashboard</a></p>` : html`<p>Visits are coming in. If they stop, the check says why.</p>`}
    <form method="post" action="${base}/check#tracking" class="inline">${csrfField(csrf)}<button class="secondary">Check my site</button></form>
    ${check ? html`<ul class="check">${check.map((l) => html`<li class="${l.ok ? 'ok' : 'bad'}"><b>${l.ok ? 'OK' : 'To fix'}</b> ${l.text}</li>`)}
      ${check.every((l) => l.ok) && waiting ? html`<li class="ok"><b>All set</b> Visit the site to see the first visit arrive.</li>` : ''}</ul>` : ''}`)}
  </ol>
</section>`;
}

// A time as YYYY-MM-DD in the dashboard's time zone.
function localDate(ts, tz) {
  const p = localParts(ts, tz);
  return isoDay(p.y, p.m, p.d);
}

const day = (t) => (t ? new Date(t).toISOString().slice(0, 10) : 'never');

// A button that posts to action, which removes or revokes one thing.
const removeForm = (action, csrf, label = 'Remove') =>
  html`<form method="post" action="${action}" class="inline">${csrfField(csrf)}<button class="link">${label}</button></form>`;

// Share links, live feeds or passkeys, each with a button to end it.
function keyTable(rows, path, csrf, empty, { made = 'Made', remove = 'Revoke' } = {}) {
  if (!rows.length) return html`<p class="note">${empty}</p>`;
  return html`<table class="tokens">
    <thead><tr><th>Name</th><th>${made}</th><th>Last used</th><th></th></tr></thead>
    <tbody>${rows.map((r) => html`<tr><td>${r.name}</td><td>${day(r.created_at)}</td><td>${day(r.last_used_at)}</td>
      <td>${removeForm(`${path}/${r.id}/delete`, csrf, remove)}</td></tr>`)}</tbody>
  </table>`;
}

// A secret that was just made, shown this once.
const createdCard = (title, secret) => html`<section class="card created" role="status">
  <h2>${title}</h2>
  <p>Copy it now. It isn't stored, so it can't be shown again.</p>
  <pre><code>${secret}</code></pre>
</section>`;

function settingsPage({ site, goals, pathRules = [], funnels = [], annotations = [], shares = [], newShare, feeds = [], newFeed, origin = '', tz = 'UTC', csrf, error, notice, added, waiting, check }) {
  const base = sitePath(site.domain);
  return html`
<div class="head"><h1>${site.domain}</h1><a href="${base}">Back to the dashboard</a></div>
${errorLine(error)}
${notice ? html`<p class="notice" role="status">${notice}</p>` : ''}
${added ? html`<p class="notice" role="status">${site.domain} is added.</p>` : ''}
${newShare ? createdCard(`New share link: ${newShare.name}`, `${origin}/share/${newShare.token}`) : ''}
${newFeed ? createdCard(`New live feed: ${newFeed.name}`, `${origin}/live/${newFeed.token}`) : ''}
${trackingCard({ site, base, origin, csrf, waiting, check })}
<section class="card">
  <h2>Your own events</h2>
  <p>Count clicks with
  <code>data-tk-event="Signup"</code> (and <code>data-tk-prop-plan="pro"</code>) on any element, or from JavaScript with
  <code>tallykeeper('Signup', { plan: 'pro' })</code>.</p>
  <h3>From an app or server</h3>
  <p><code>POST /api/v1/event</code> with the header <code>X-Site-Key: ${site.api_key}</code> and a JSON body like
  <code>{"n": "Signup", "path": "/onboarding", "p": {"plan": "pro"}}</code>, or use the <a href="https://github.com/thomassidor/tallykeeper/blob/main/sdk/tallykeeper-client.js">app client</a>, one file to copy.
  The key only lets someone send events for this site, but don't publish it where you don't have to.</p>
</section>
<section class="card">
  <h2>Goals</h2>
  ${goals.length ? html`<ul class="goals">${goals.map((g) => html`
    <li>${g.kind === 'event' ? 'Event' : 'Visit'} <code>${g.match}</code>
      ${removeForm(`${base}/goals/${g.id}/delete`, csrf)}</li>`)}</ul>`
    : html`<p class="note">No goals yet.</p>`}
  <form method="post" action="${base}/goals" class="row">
    ${csrfField(csrf)}
    <label>Kind <select name="kind"><option value="event">Custom event</option><option value="path">Page visit</option></select></label>
    <label class="grow"><span>Event name, or path like <code>/thanks</code> or <code>/blog/*</code></span> <input name="match" required></label>
    <button>Add goal</button>
  </form>
</section>
<section class="card">
  <h2>Annotations</h2>
  <p class="note">Notes on the chart, such as a deploy or a post. Scripts can add them with an annotate token (see <a href="/settings">Settings</a>).</p>
  ${annotations.length ? html`<ul class="goals">${annotations.map((a) => html`
    <li><span class="when">${localDate(a.ts, tz)}</span> ${a.text}
      ${removeForm(`${base}/annotations/${a.id}/delete`, csrf)}</li>`)}</ul>`
    : html`<p class="note">No annotations yet.</p>`}
  <form method="post" action="${base}/annotations" class="row">
    ${csrfField(csrf)}
    <label>Date <input type="date" name="date" required></label>
    <label class="grow">Note <input name="text" required maxlength="200" placeholder="Posted on Hacker News"></label>
    <button>Add</button>
  </form>
</section>
<section class="card">
  <h2>Funnels</h2>
  ${funnels.length ? html`<ul class="goals">${funnels.map((f) => html`
    <li><b>${f.name}</b>: ${f.steps.map((x, i) => html`${i ? ' → ' : ''}${stepLabel(x)}`)}
      ${removeForm(`${base}/funnels/${f.id}/delete`, csrf)}</li>`)}</ul>`
    : html`<p class="note">No funnels yet.</p>`}
  <form method="post" action="${base}/funnels" class="stack">
    ${csrfField(csrf)}
    <label>Name <input name="name" required placeholder="Signup"></label>
    <label><span>Steps, one per line: a path like <code>/pricing</code> or <code>/blog/*</code>, or a custom event name</span>
      <textarea name="steps" rows="4" required placeholder="/pricing&#10;/signup&#10;Signup"></textarea></label>
    <button>Add funnel</button>
  </form>
</section>
<section class="card">
  <h2>Paths</h2>
  <p class="note">Anything in a path that looks like an email address, a token or a long number is always stored as
  <code>:email</code>, <code>:token</code>, <code>:id</code> or <code>:number</code>. Here you can also stop tracking some paths,
  or count paths that hold a name or an ID as one page. <code>*</code> matches anything, slashes included.</p>
  ${pathRules.length ? html`<ul class="goals">${pathRules.map((r) => html`
    <li>${r.kind === 'exclude' ? "Don't track" : 'Count as one page'} <code>${r.match}</code>
      ${removeForm(`${base}/paths/${r.id}/delete`, csrf)}</li>`)}</ul>`
    : html`<p class="note">No path rules yet.</p>`}
  <form method="post" action="${base}/paths" class="row">
    ${csrfField(csrf)}
    <label>Rule <select name="kind"><option value="mask">Count as one page</option><option value="exclude">Don't track</option></select></label>
    <label class="grow"><span>Path like <code>/u/*</code> or <code>/admin/*</code></span> <input name="match" required></label>
    <button>Add rule</button>
  </form>
</section>
<section class="card">
  <h2>Share links</h2>
  <p class="note">A share link shows this site's dashboard to anyone who has it, without a login. It is read-only:
  no settings, no export and no live count. Revoke it to stop it working.</p>
  ${keyTable(shares, `${base}/shares`, csrf, 'No share links yet.')}
  <form method="post" action="${base}/shares" class="row">
    ${csrfField(csrf)}
    <label class="grow">Name <input name="name" required maxlength="80" placeholder="For the client"></label>
    <button>Make a share link</button>
  </form>
</section>
<section class="card">
  <h2>Live feeds</h2>
  <p class="note">A live feed is a secret URL that answers how many visitors are on this site now, as JSON, for a widget
  or a smart-home tile: <code>{"site":"${site.domain}","visitors":3,"window":300,"at":"…"}</code>. Anyone with it can
  read the count and nothing else. Revoke it to stop it working. For all sites in one feed, see <a href="/settings#feeds">Settings</a>.</p>
  ${keyTable(feeds, `${base}/feeds`, csrf, 'No live feeds yet.')}
  <form method="post" action="${base}/feeds" class="row">
    ${csrfField(csrf)}
    <label class="grow">Name <input name="name" required maxlength="80" placeholder="Homey"></label>
    <button>Make a live feed</button>
  </form>
</section>
<section class="card">
  <h2>Data retention</h2>
  <form method="post" action="${base}/retention" class="row">
    ${csrfField(csrf)}
    <label><span>Days to keep events</span> <input name="days" type="number" min="1" max="3650" value="${site.retention_days}"></label>
    <button>Save</button>
  </form>
</section>
<section class="card danger">
  <h2>Delete this site</h2>
  <p>Deletes the site, its goals and every event stored for it. This can't be undone.</p>
  <form method="post" action="${base}/delete" class="row">
    ${csrfField(csrf)}
    <label class="grow"><span>Type <code>${site.domain}</code> to confirm</span> <input name="confirm" required autocomplete="off"></label>
    <button class="danger">Delete everything</button>
  </form>
</section>`;
}

// Settings for all sites: API tokens, live feeds, alerts and passkeys.
function globalSettingsPage({ tokens, feeds = [], passkeys = [], alerts = {}, zones, zone, csrf, newToken, newFeed, error, notice, origin }) {
  return html`
<div class="head"><h1>Settings</h1><a href="/">Back to the sites</a></div>
${errorLine(error)}
${notice ? html`<p class="notice" role="status">${notice}</p>` : ''}
${newToken ? createdCard(`New token: ${newToken.name}`, newToken.value) : ''}
${newFeed ? createdCard(`New live feed: ${newFeed.name}`, `${origin}/live/${newFeed.token}`) : ''}
<section class="card">
  <h2>API tokens</h2>
  <p>A <b>read</b> token reads the same counts as the dashboard, as JSON, for a widget or a script:</p>
  <pre><code>curl -H "Authorization: Bearer tkt_…" ${origin}/api/v1/sites
curl -H "Authorization: Bearer tkt_…" "${origin}/api/v1/stats?site=example.com&amp;period=7d"</code></pre>
  <p>An <b>annotate</b> token can only add notes to the charts, for example from a deploy script:</p>
  <pre><code>curl -H "Authorization: Bearer tkt_…" -d '{"site":"example.com","text":"Deployed v1.2"}' ${origin}/api/v1/annotations</code></pre>
  ${tokens.length ? html`<table class="tokens">
    <thead><tr><th>Name</th><th>Can</th><th>Made</th><th>Last used</th><th></th></tr></thead>
    <tbody>${tokens.map((t) => html`<tr><td>${t.name}</td><td>${SCOPES[t.scope]}</td><td>${day(t.created_at)}</td><td>${day(t.last_used_at)}</td>
      <td>${removeForm(`/settings/tokens/${t.id}/delete`, csrf, 'Revoke')}</td></tr>`)}</tbody>
  </table>` : html`<p class="note">No tokens yet.</p>`}
  <form method="post" action="/settings/tokens" class="row">
    ${csrfField(csrf)}
    <label class="grow">Name <input name="name" required placeholder="Phone widget"></label>
    <label>Can <select name="scope">${Object.entries(SCOPES).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>
    <button>Make a token</button>
  </form>
</section>
<section class="card" id="feeds">
  <h2>Live feeds</h2>
  <p class="note">A live feed is a secret URL that answers how many visitors are on your sites now, as JSON, for a widget
  or a smart-home tile: <code>{"visitors":5,"sites":{"example.com":3,…},"window":300,"at":"…"}</code>. Anyone with it can
  read these counts and nothing else. For one site's count only, make the feed in that site's settings.</p>
  ${keyTable(feeds, '/settings/feeds', csrf, 'No live feeds of all sites yet.')}
  <form method="post" action="/settings/feeds" class="row">
    ${csrfField(csrf)}
    <label class="grow">Name <input name="name" required maxlength="80" placeholder="Homey"></label>
    <button>Make a live feed</button>
  </form>
</section>
<section class="card" id="alerts">
  <h2>Alerts</h2>
  <p>Every hour, what <i>Worth a look</i> finds on the start page (a spike, a new referrer, a page that keeps showing
  the not-found page, a site gone quiet) is sent to a webhook, each finding once. Slack, Discord, Mattermost and Google Chat
  show the JSON as a message; ntfy wants plain text. For a webhook that reads only its address, put <code>{text}</code> in it
  and the message goes there, as with Homey: <code>https://webhook.homey.app/&lt;homey-id&gt;/tallykeeper?tag={text}</code>.
  Alerts hold counts, site names and paths, nothing about a visitor.</p>
  <form method="post" action="/settings/alerts" class="row">
    ${csrfField(csrf)}
    <label class="grow">Webhook <input name="webhook" type="url" value="${alerts.url || ''}" placeholder="https://…" autocomplete="off"></label>
    <label>Send as <select name="format">${[['json', 'JSON'], ['text', 'Plain text']].map(([k, v]) =>
      html`<option value="${k}"${raw(alerts.format === k ? ' selected' : '')}>${v}</option>`)}</select></label>
    <button>Save</button>
  </form>
  ${alerts.url ? html`<p class="note">Last alert sent: ${day(alerts.lastSent)}.${alerts.lastError ? html` <span class="error">Last failure ${alerts.lastError}.</span>` : ''}
    Links in alerts point to ${alerts.baseUrl || 'nowhere'}. Clear the field and save to turn alerts off.</p>
  <form method="post" action="/settings/alerts/test" class="inline">${csrfField(csrf)}<button class="secondary">Send a test alert</button></form>`
    : html`<p class="note">Alerts are off.</p>`}
</section>
<section class="card">
  <h2>Time zone</h2>
  ${zones ? html`<form method="post" action="/settings/tz" class="row">
    ${csrfField(csrf)}
    <label class="grow">Where a day begins ${zoneSelect(zones, zone)}</label>
    <button>Save</button>
  </form>` : html`<p class="note">${zone}, set by <code>TK_TZ</code> or <code>--tz</code> where the server starts.</p>`}
</section>
<section class="card">
  <h2>Passkeys</h2>
  <p>Log in with your phone, your computer's fingerprint or face unlock, or a password manager instead of typing the password.
  The password keeps working too. Passkeys need the dashboard on HTTPS, or on localhost.</p>
  ${keyTable(passkeys, '/settings/passkeys', csrf, 'No passkeys yet.', { made: 'Added', remove: 'Remove' })}
  <form class="row" data-passkey-add>
    ${csrfField(csrf)}
    <label class="grow">Name <input name="name" maxlength="80" placeholder="My phone"></label>
    <button>Add a passkey</button>
  </form>
  <p class="error" role="alert" data-passkey-error hidden></p>
</section>`;
}

function notFoundPage({ text = null, home = true } = {}) {
  return html`<section class="card narrow"><h1>Not found</h1>${text ? html`<p>${text}</p>` : ''}${home ? html`<p><a href="/">Back to the sites</a></p>` : ''}</section>`;
}

module.exports = { notice, sitePath, loginPage, setupPage, sitesPage, sitePage, settingsPage, globalSettingsPage, notFoundPage };
