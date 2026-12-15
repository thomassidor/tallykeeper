'use strict';
// Tiny HTML helpers. Every value goes through esc() unless it is markup we built.

const RAW = Symbol('raw');

function esc(v) {
  if (v && v[RAW]) return v.html;
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function raw(html) {
  return { [RAW]: true, html };
}

// Tagged template: html`<p>${value}</p>` escapes value; arrays are joined.
function html(strings, ...values) {
  let out = strings[0];
  values.forEach((v, i) => {
    out += Array.isArray(v) ? v.map(esc).join('') : esc(v);
    out += strings[i + 1];
  });
  return raw(out);
}

function compact(n) {
  if (n < 10000) return n.toLocaleString('en-US');
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e5 ? 1 : 0).replace(/\.0$/, '')}K`;
  return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
}

// The mark in one colour (brand/mark-mono.svg), for the footer.
const TALLY = '<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M18 17v30M27 17v30M36 17v30M45 17v30M11 41L53 23" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/></svg>';

function layout({ title, csrf, user, body, geo, share = false }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${esc(title)} · tallykeeper</title>
<meta name="theme-color" content="#14213d">
<link rel="icon" href="/static/mark.svg" type="image/svg+xml">
<link rel="stylesheet" href="/static/app.css">
<script src="/static/app.js" defer></script>
</head>
<body>
<header class="top">
  ${share ? '<span class="brand"><img src="/static/mark.svg" alt="" width="28" height="28">tallykeeper</span>'
    : '<a class="brand" href="/"><img src="/static/mark.svg" alt="" width="28" height="28">tallykeeper</a>'}
  ${user ? `<nav class="user"><a href="/settings">Settings</a><form method="post" action="/logout"><input type="hidden" name="_csrf" value="${esc(csrf)}"><button class="link">Log out</button></form></nav>` : ''}
</header>
<main>
${esc(body)}
</main>
<footer>
  ${TALLY}<span>You keep the tally. Your visitors keep their privacy. No cookies, no personal data. Free software under the AGPL-3.0.${geo ? ' · <a href="https://db-ip.com">IP Geolocation by DB-IP</a>' : ''}</span>
</footer>
</body>
</html>`;
}

module.exports = { esc, raw, html, compact, layout };
