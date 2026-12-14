'use strict';
// The dashboard pages, rendered on the server. Only /static/app.js runs in the
// browser, and only to add the chart's hover readout.

const { html, raw, esc, compact } = require('./html');
const { PERIODS } = require('../time');

function csrfField(csrf) {
  return html`<input type="hidden" name="_csrf" value="${csrf}">`;
}

function loginPage({ error, setup }) {
  return html`
<section class="card narrow login">
  <img class="mark" src="/static/mark.svg" alt="" width="64" height="64">
  <h1>eventkeeper</h1>
  <p class="tagline">Counts, not people.</p>
  ${setup ? html`<p class="note">No account exists yet. Create one on the server with <code>eventkeeper admin set-password</code>.</p>` : ''}
  ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
  <form method="post" action="/login" class="stack">
    <label>Username <input name="username" autocomplete="username" required value="admin"></label>
    <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
    <button>Log in</button>
  </form>
</section>`;
}

function sitesPage({ sites, csrf, error }) {
  return html`
<section class="card">
  <h1>Sites</h1>
  ${sites.length ? html`<ul class="sites">${sites.map((s) => html`<li><a href="/sites/${encodeURIComponent(s.domain)}">${s.domain}</a></li>`)}</ul>`
    : html`<p class="note">No sites yet. Add the first one below.</p>`}
</section>
<section class="card">
  <h2>Add a site</h2>
  ${error ? html`<p class="error" role="alert">${error}</p>` : ''}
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

// The dashboard URL for a state { period, fromDate, toDate, filters }, with changes applied.
function siteUrl(domain, state, changes = {}) {
  const st = { ...state, ...changes, filters: { ...state.filters, ...(changes.filters || {}) } };
  const q = new URLSearchParams();
  q.set('period', st.period);
  if (st.period === 'custom') { q.set('from', st.fromDate); q.set('to', st.toDate); }
  for (const [k, v] of Object.entries(st.filters)) if (v !== undefined) q.set(`f.${k}`, v ?? '');
  return `/sites/${encodeURIComponent(domain)}?${q}`;
}

function periodNav(domain, state, period) {
  const hidden = Object.entries(state.filters).map(([k, v]) => html`<input type="hidden" name="f.${k}" value="${v ?? ''}">`);
  return html`<nav class="filters" aria-label="Period">${Object.entries(PERIODS).map(([k, label]) =>
    html`<a href="${siteUrl(domain, state, { period: k })}"${raw(k === state.period ? ' aria-current="true"' : '')}>${label}</a>`)}
  <details class="custom"${raw(state.period === 'custom' ? ' open' : '')}>
    <summary${raw(state.period === 'custom' ? ' aria-current="true"' : '')}>Custom</summary>
    <form method="get" action="/sites/${encodeURIComponent(domain)}" class="row">
      <input type="hidden" name="period" value="custom">${hidden}
      <label><span>From</span> <input type="date" name="from" required value="${period.fromDate || ''}"></label>
      <label><span>To</span> <input type="date" name="to" required value="${period.toDate || ''}"></label>
      <button>Show</button>
    </form>
  </details></nav>`;
}

function filterChips(domain, state, labels) {
  const active = Object.entries(state.filters);
  if (!active.length) return '';
  return html`<nav class="chips" aria-label="Active filters">${active.map(([k, v]) => html`
    <a class="chip" href="${siteUrl(domain, state, { filters: { [k]: undefined } })}" title="Remove this filter">
      ${FILTER_NAMES[k]} is <b>${(labels[k] || ((x) => x))(v)}</b> <span aria-hidden="true">×</span></a>`)}
    ${active.length > 1 ? html`<a href="${siteUrl(domain, { ...state, filters: {} })}">Clear all</a>` : ''}</nav>`;
}

// downIsGood: for bounce rate, where fewer is better.
function delta(now, before, downIsGood = false) {
  if (!before) return '';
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

function chart(series, bucket) {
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
  const data = JSON.stringify({ m, W, H, labels: series.map((p) => p.label),
    xs: series.map((_, i) => x(i)), series: SERIES.map((s) => ({ ...s, values: series.map((p) => p[s.key]), ys: series.map((p) => y(p[s.key])) })) });

  return raw(`
<figure class="chart" data-chart>
  <figcaption>
    <span class="legend">${SERIES.map((s) => `<span><i class="key ${s.cls}"></i>${s.label}</span>`).join('')}</span>
  </figcaption>
  <div class="plot">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Visitors and page views over time">
      ${grid}<line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>${xlabels}${lines}
      <line class="crosshair" y1="${m.t}" y2="${m.t + ih}" x1="0" x2="0" visibility="hidden"/>
      ${SERIES.map((s) => `<circle class="dot ${s.cls}" r="4" visibility="hidden"/>`).join('')}
      <rect class="hit" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}" tabindex="0" aria-label="Chart readout, use left and right arrow keys"/>
    </svg>
    <div class="tooltip" hidden></div>
  </div>
  <script type="application/json">${data.replace(/</g, '\\u003c')}</script>
  <details class="table-view">
    <summary>Show as table</summary>
    <table><thead><tr><th>Period</th><th class="num">Visitors</th><th class="num">Page views</th></tr></thead>
    <tbody>${series.map((p) => `<tr><td>${esc(p.label)}</td><td class="num">${p.visitors.toLocaleString('en-US')}</td><td class="num">${p.pageviews.toLocaleString('en-US')}</td></tr>`).join('')}</tbody></table>
  </details>
</figure>`);
}

// A list with thin proportional bars behind each row. With filter (a column
// name) and link (a function from value to URL), each name filters by itself.
function list(title, rows, { empty = 'Nothing yet', label = (v) => v, valueKey = 'visitors', valueLabel = 'Visitors', link = null } = {}) {
  const max = Math.max(1, ...rows.map((r) => r[valueKey]));
  return html`
<section class="card list">
  <h3>${title}</h3>
  ${rows.length ? html`
  <table>
    <thead><tr><th>${title}</th><th class="num">${valueLabel}</th></tr></thead>
    <tbody>${rows.map((r) => html`
      <tr><td><span class="bar" data-w="${((r[valueKey] / max) * 100).toFixed(1)}"></span>${link
        ? html`<a class="name" href="${link(r.value)}" title="Filter by this">${label(r.value)}</a>`
        : html`<span class="name">${label(r.value)}</span>`}</td>
          <td class="num">${r[valueKey].toLocaleString('en-US')}</td></tr>`)}</tbody>
  </table>` : html`<p class="note">${empty}</p>`}
</section>`;
}

function sitePage(d) {
  const { site, period, filters, sum, prev, series, lists, events, props, goals } = d;
  const dir = (v) => v ?? 'Direct / none';
  const unk = (v) => v ?? 'Unknown';
  const none = (v) => v ?? '(none)';
  const state = { period: period.name, fromDate: period.fromDate, toDate: period.toDate, filters };
  const by = (col) => (v) => siteUrl(site.domain, state, { filters: { [col]: v } });
  const labels = { referrer: dir, country: unk, device: unk, browser: unk, os: unk, utm_source: none, utm_medium: none, utm_campaign: none };
  const prevName = period.name === 'custom' ? 'period of the same length before it' : period.title.toLowerCase().replace('last ', '');
  return html`
<div class="head">
  <h1>${site.domain}</h1>
  <span class="live${d.live ? '' : ' zero'}" data-live="/sites/${encodeURIComponent(site.domain)}/live" title="Visitors with an event in the last 5 minutes" aria-live="polite"><i class="pulse" aria-hidden="true"></i><b>${String(d.live ?? 0)}</b> ${d.live === 1 ? 'visitor' : 'visitors'} now</span>
  <span class="actions"><a href="${siteUrl(site.domain, state).replace('?', '/export.csv?')}" download>Export CSV</a>
    <a href="/sites/${encodeURIComponent(site.domain)}/settings">Settings</a></span>
</div>
${periodNav(site.domain, state, period)}
${filterChips(site.domain, state, labels)}
<section class="tiles">
  ${tile('Unique visitors', sum.visitors, prev.visitors)}
  ${tile('Visits', sum.visits, prev.visits)}
  ${tile('Page views', sum.pageviews, prev.pageviews)}
  ${tile('Bounce rate', sum.bounceRate, prev.bounceRate, { format: (v) => `${Math.round(v * 100)}%`, downIsGood: true })}
  ${tile('Visit duration', sum.visitDuration, prev.visitDuration, { format: duration })}
  ${tile('Custom events', sum.events, prev.events)}
</section>
<section class="card">${chart(series, period.bucket)}</section>
<p class="note small">Unique visitors are counted per day, so a person who visits on two days counts twice. A visit ends after
  30 minutes without activity; a bounce is a visit with one page view and nothing else. Changes are against the previous ${prevName}.</p>
<div class="grid2">
  ${list('Pages', lists.path, { link: by('path') })}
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
<section class="card list multi">
  <h3>Custom events</h3>
  ${events.length ? html`
  <table>
    <thead><tr><th>Event</th><th class="num">Visitors</th><th class="num">Count</th></tr></thead>
    <tbody>${events.map((e) => html`
      <tr><td>${props[e.value] && props[e.value].length ? html`<details><summary>${e.value}</summary>
        <table class="props"><tbody>${props[e.value].map((p) => html`<tr><td><code>${p.key}</code> = ${p.value}</td><td class="num">${p.count.toLocaleString('en-US')}</td></tr>`)}</tbody></table>
        </details>` : e.value}</td>
        <td class="num">${e.visitors.toLocaleString('en-US')}</td><td class="num">${e.count.toLocaleString('en-US')}</td></tr>`)}</tbody>
  </table>` : html`<p class="note">No custom events in this period.</p>`}
</section>
<section class="card list multi">
  <h3>Goals</h3>
  ${goals.length ? html`
  <table>
    <thead><tr><th>Goal</th><th class="num">Visitors</th><th class="num">Conversion</th></tr></thead>
    <tbody>${goals.map((g) => html`<tr><td>${g.kind === 'event' ? 'Event' : 'Visit'} <code>${g.match}</code></td>
      <td class="num">${g.visitors.toLocaleString('en-US')}</td><td class="num">${(g.rate * 100).toFixed(1)}%</td></tr>`)}</tbody>
  </table>` : html`<p class="note">No goals yet. Add them in <a href="/sites/${encodeURIComponent(site.domain)}/settings">settings</a>.</p>`}
</section>`;
}

function snippet(domain) {
  return `<script defer src="/_ek/script.js" data-outbound data-downloads></script>`
    + `\n<!-- On a site that doesn't proxy /_ek/ to eventkeeper, use the full URL and add data-domain="${domain}". -->`;
}

function settingsPage({ site, goals, csrf, error, notice }) {
  const base = `/sites/${encodeURIComponent(site.domain)}`;
  return html`
<div class="head"><h1>${site.domain}</h1><a href="${base}">Back to the dashboard</a></div>
${error ? html`<p class="error" role="alert">${error}</p>` : ''}
${notice ? html`<p class="notice" role="status">${notice}</p>` : ''}
<section class="card">
  <h2>Tracking snippet</h2>
  <p>Put this in every page's <code>&lt;head&gt;</code>. Track your own events with
  <code>data-ek-event="Signup"</code> (and <code>data-ek-prop-plan="pro"</code>) on any element, or from JavaScript with
  <code>eventkeeper('Signup', { plan: 'pro' })</code>.</p>
  <pre><code>${snippet(site.domain)}</code></pre>
  <h3>From an app or server</h3>
  <p><code>POST /api/v1/event</code> with the header <code>X-Site-Key: ${site.api_key}</code> and a JSON body like
  <code>{"n": "Signup", "path": "/onboarding", "p": {"plan": "pro"}}</code>, or use the small client in eventkeeper's <code>sdk/</code> folder.
  The key only lets someone send events for this site, but don't publish it where you don't have to.</p>
</section>
<section class="card">
  <h2>Goals</h2>
  ${goals.length ? html`<ul class="goals">${goals.map((g) => html`
    <li>${g.kind === 'event' ? 'Event' : 'Visit'} <code>${g.match}</code>
      <form method="post" action="${base}/goals/${g.id}/delete" class="inline">${csrfField(csrf)}<button class="link">Remove</button></form></li>`)}</ul>`
    : html`<p class="note">No goals yet.</p>`}
  <form method="post" action="${base}/goals" class="row">
    ${csrfField(csrf)}
    <label>Kind <select name="kind"><option value="event">Custom event</option><option value="path">Page visit</option></select></label>
    <label class="grow"><span>Event name, or path like <code>/thanks</code> or <code>/blog/*</code></span> <input name="match" required></label>
    <button>Add goal</button>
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

function notFoundPage() {
  return html`<section class="card narrow"><h1>Not found</h1><p><a href="/">Back to the sites</a></p></section>`;
}

module.exports = { siteUrl, duration, loginPage, sitesPage, sitePage, settingsPage, notFoundPage, ticks, chart };
