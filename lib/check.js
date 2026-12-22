'use strict';
// Finds out why visits don't arrive: whether the dashboard's own address can be
// reached, and whether a site has the snippet and forwards /_tk/* to here.
//
// Both ask for /_tk/ping?check=<id> at the address in question. The id is made
// here and used once, so a ping that comes in with it proves that the address
// leads to this tallykeeper, and shows what the proxies on the way pass on. Only
// yes-or-no answers are kept, in memory, until the check has read them.

const crypto = require('node:crypto');
const { normalizeHost } = require('./ingest');

const TIMEOUT = 10e3;
const MAX_PAGE = 1024 * 1024;
const MARK = '/*! tallykeeper tracker';

function createPings() {
  const waiting = new Map();
  return {
    // Runs fn(id) and returns what the ping with that id brought, or null.
    async during(fn) {
      const id = crypto.randomBytes(16).toString('hex');
      waiting.set(id, null);
      try {
        await fn(id);
        return waiting.get(id);
      } finally {
        waiting.delete(id);
      }
    },
    seen(id, info) {
      if (waiting.has(id)) waiting.set(id, info);
    },
  };
}

// A failed request in plain words: { kind, text }.
function why(err, host) {
  const all = [err, err.cause, ...((err.cause && err.cause.errors) || [])].filter(Boolean);
  const code = all.map((e) => e.code).find((c) => typeof c === 'string') || '';
  if (['ENOTFOUND', 'EAI_AGAIN', 'ENODATA'].includes(code)) return { kind: 'dns', text: `the name ${host} doesn't lead anywhere` };
  if (code === 'ECONNREFUSED') return { kind: 'closed', text: `nothing answers at ${host}` };
  if (err.name === 'TimeoutError' || /TIMEDOUT|TIMEOUT|UNREACH/.test(code)) return { kind: 'closed', text: `${host} doesn't answer` };
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO|EPROTO/.test(code)) return { kind: 'cert', text: `${host} has no valid HTTPS certificate` };
  return { kind: 'other', text: `${host} can't be reached (${code || err.message})` };
}

async function get(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT), headers: { 'User-Agent': 'tallykeeper check', Accept: 'text/html,*/*' } });
  let text = '';
  const dec = new TextDecoder();
  if (res.body) for await (const c of res.body) {
    text += dec.decode(c, { stream: true });
    if (text.length > MAX_PAGE) break;
  }
  return { status: res.status, url: res.url || url, text };
}

// Whether https://<domain> leads to this tallykeeper. Null when it does, else
// what is wrong and what to do about it.
async function checkAddress(domain, pings, { fetchImpl } = {}) {
  let err = null;
  const seen = await pings.during((id) => get(`https://${domain}/_tk/ping?check=${id}`, fetchImpl).catch((e) => { err = e; }));
  if (seen) return null;
  if (!err) return `something else answers at https://${domain}. Point the name at this machine, or have the web server there pass everything for ${domain} on to tallykeeper.`;
  const w = why(err, domain);
  const fix = {
    dns: "Add a DNS record for it with this machine's public address. A new one can take a few minutes to work.",
    closed: 'Check that the name points at this machine, and that ports 80 and 443 are open in its firewall (at home: forwarded by the router).',
    cert: 'Caddy gets one by itself once the name points at this machine and ports 80 and 443 are open. If it takes more than a few minutes, "docker compose logs caddy" says why.',
  }[w.kind] || '';
  return `${w.text}. ${fix}`.trim();
}

// At start: says in the log when the address works, and until then what is
// missing, each reason once.
const DELAYS = [5, 10, 15, 30, 60, 60, 120, 300, 300, 600, 900, 1800].map((s) => s * 1000);
function watchAddress(domain, pings, { delays = DELAYS, log = console, fetchImpl } = {}) {
  let timer = null, stopped = false, last = null, n = 0;
  async function run() {
    const wrong = await checkAddress(domain, pings, { fetchImpl });
    if (stopped) return;
    if (!wrong) { log.log(`https://${domain} works: it leads to this tallykeeper.`); return; }
    // the first seconds of a new certificate aren't worth a line
    if (n > 0 && wrong !== last) { log.log(`https://${domain} doesn't work yet: ${wrong}`); last = wrong; }
    if (n >= delays.length) {
      log.log(`No longer checking https://${domain}. The check runs from this machine, and some home routers don't let it reach its own public address: try the address in a browser too.`);
      return;
    }
    timer = setTimeout(run, delays[n++]);
    timer.unref();
  }
  const first = run();
  return { first, stop() { stopped = true; clearTimeout(timer); } };
}

const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? m[1] ?? m[2] ?? m[3] : null;
};

// The tracker's <script> tag in a page: { src, domain }, or null.
function findSnippet(page) {
  // split, not one pattern over the whole page, so that no page takes long to read
  const [before, ...rest] = page.split('<!--');
  const shown = before + rest.map((p) => { const end = p.indexOf('-->'); return end < 0 ? '' : p.slice(end + 3); }).join('');
  for (const part of shown.split(/<script(?=[\s/>])/i).slice(1)) {
    const end = part.indexOf('>');
    if (end < 0) break;
    const tag = part.slice(0, end);
    const src = attr(tag, 'src');
    if (src && /\/_tk\/script\.js([?#].*)?$/.test(src)) return { src: src.replace(/&amp;/g, '&'), domain: attr(tag, 'data-domain') };
  }
  return null;
}

// Looks at a site as a visitor's browser would. isSite(domain) says whether
// tallykeeper counts it; ownHost is the dashboard's host. Returns lines of
// { ok, text }, in the order to fix them.
async function checkSite(domain, { pings, isSite, ownHost, fetchImpl }) {
  const lines = [];
  const say = (ok, text) => { lines.push({ ok, text }); return lines; };

  let home = null, first = null;
  for (const url of [`https://${domain}/`, `https://www.${domain}/`, `http://${domain}/`]) {
    try { home = await get(url, fetchImpl); break; } catch (err) { first ??= why(err, domain); }
  }
  if (!home) return say(false, `The site can't be opened from here: ${first.text}.`);
  const at = new URL(home.url);
  const host = normalizeHost(at.hostname);
  if (host !== domain && !host.endsWith(`.${domain}`)) {
    return say(false, `${domain} sends its visitors on to ${host}.${isSite(host) ? ' Look at that site instead.' : ` Add ${host} as a site: that is where they are counted.`}`);
  }
  if (home.status >= 400) say(false, `The home page answers with an error (${home.status}), so this check can't see all of it.`);

  const snippet = findSnippet(home.text);
  if (!snippet) say(false, "The snippet isn't on the home page. Add it to the page's <head> and publish the site. (If a script or a tag manager adds it, this check can't see it.)");
  else {
    const counted = normalizeHost(snippet.domain || host);
    if (isSite(counted)) say(true, 'The snippet is on the home page.');
    else say(false, `The snippet on the home page counts for ${counted}, which isn't a site here. ${snippet.domain ? 'Correct or remove its data-domain.' : `Add ${counted} as a site, or put data-domain="${domain}" in the snippet.`}`);
  }

  const script = new URL(snippet ? snippet.src : '/_tk/script.js', at);
  let got;
  try { got = await get(script.href, fetchImpl); } catch (err) { return say(false, `The tracker can't be loaded: ${why(err, script.host).text}.`); }
  if (got.status >= 500) return say(false, `${script.host} forwards /_tk/ but gets no answer from tallykeeper (${got.status}). Check the address it forwards to.`);
  if (!got.text.startsWith(MARK)) return say(false, `${script.host} doesn't forward /_tk/ to tallykeeper: it answers ${script.pathname} itself (${got.status}). Add the forwarding, and reload the web server. If it is there, a rule that comes first answers instead, such as Caddy's try_files.`);

  const seen = await pings.during((id) => get(new URL(`ping?check=${id}`, script).href, fetchImpl).catch(() => {}));
  if (!seen) return say(false, `${script.host} forwards /_tk/ to another tallykeeper than this one, or keeps old answers in a cache.`);
  if (seen.key === 'wrong') return say(false, 'The X-Site-Key in the forwarding is not a key of this tallykeeper. Copy the forwarding from this page again.');
  if (script.host === ownHost) return say(true, 'The tracker loads straight from tallykeeper.');
  if (seen.key === 'right' && !seen.visitor) return say(false, "The forwarding leaves out X-Tk-Visitor, the visitor's address, so all visitors count as one. Copy the forwarding from this page again.");
  if (seen.key !== 'right' && (seen.host === ownHost || !seen.forwardedFor)) {
    return say(false, "The forwarding works, but tallykeeper doesn't get the visitors' addresses, so all visitors count as one. Use the forwarding on this page, which has two header lines for it.");
  }
  return say(true, `${script.host} forwards /_tk/ to tallykeeper.`);
}

module.exports = { createPings, checkAddress, watchAddress, checkSite, findSnippet, why };
