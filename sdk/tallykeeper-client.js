'use strict';
// tallykeeper's app client: send events from an app or server to tallykeeper's
// /api/v1/event. One file, no dependencies; Node 16+ and browsers. It never
// throws into your app: a failed send is dropped (and passed to onError).
//
//   const { createClient } = require('./tallykeeper-client');
//   const tk = createClient({ endpoint: 'https://stats.example.com', siteKey: 'tk_…',
//                             props: { app_version: '1.6.0' } });
//   tk.track('Device added', { driver: 'calendar' });
//
// Don't put personal data in event names or props. Props are a flat object of
// at most 10 strings, numbers or booleans (strings up to 100 characters).

function createClient(options = {}) {
  const endpoint = String(options.endpoint || '').replace(/\/+$/, '');
  const siteKey = options.siteKey;
  const base = options.props || {};
  const timeout = options.timeoutMs || 5000;
  const onError = typeof options.onError === 'function' ? options.onError : () => {};
  const enabled = options.enabled !== false && !!endpoint && !!siteKey;
  const pending = new Set();

  function failed(err) {
    try { onError(err); } catch { /* ignore */ }
    return Promise.resolve(false);
  }

  function track(name, props, opts = {}) {
    if (!enabled || !name) return Promise.resolve(false);
    let body;
    try {
      body = JSON.stringify({ n: String(name), path: opts ? opts.path : undefined, p: { ...base, ...(props || {}) } });
    } catch (err) { // props that JSON can't hold, such as a BigInt or a circular object
      return failed(err);
    }
    const p = post(`${endpoint}/api/v1/event`, body, siteKey, timeout)
      .then((status) => {
        if (status !== 202) throw new Error(`tallykeeper answered ${status}`);
        return true;
      })
      .catch(failed)
      .finally(() => pending.delete(p));
    pending.add(p);
    return p;
  }

  // Waits for events still being sent, e.g. before an app shuts down.
  function flush() {
    return Promise.all([...pending]).then(() => undefined);
  }

  return { track, flush, enabled };
}

function post(url, body, key, timeout) {
  const headers = { 'Content-Type': 'application/json', 'X-Site-Key': key };
  if (typeof fetch === 'function') {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = ctrl && setTimeout(() => ctrl.abort(), timeout);
    return fetch(url, { method: 'POST', headers, body, signal: ctrl && ctrl.signal, credentials: 'omit', keepalive: true })
      .then((res) => res.status)
      .finally(() => t && clearTimeout(t));
  }
  // Older Node without fetch.
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = require(u.protocol === 'https:' ? 'https' : 'http');
    const req = mod.request(u, { method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }, timeout }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

module.exports = { createClient };
