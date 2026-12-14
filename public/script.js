/*! tallykeeper tracker | AGPL-3.0 | no cookies, no storage, no fingerprinting */
(function () {
  'use strict';
  var w = window, d = document, l = location, nav = navigator;
  var s = d.currentScript;
  if (!s) return;
  var attr = function (n) { return s.getAttribute(n); };
  var endpoint = attr('data-api') || s.src.replace(/[^/]*(\?.*)?$/, 'e');
  var domain = attr('data-domain') || l.hostname.replace(/^www\./, '');
  var debug = s.hasAttribute('data-debug');
  var local = /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(l.hostname) || l.protocol === 'file:';
  // data-respect-gpc: send nothing when the browser asks not to be tracked
  // (Global Privacy Control, or the older Do Not Track).
  var optedOut = s.hasAttribute('data-respect-gpc') &&
    (nav.globalPrivacyControl === true || nav.doNotTrack === '1' || w.doNotTrack === '1');
  var firstView = true, lastPath = null;

  // The page URL without its query string, except UTM campaign parameters,
  // so tokens, emails or search terms in URLs never leave the browser.
  function pageUrl() {
    var q = [], m, re = /[?&](utm_(?:source|medium|campaign)=[^&#]*)/g;
    while ((m = re.exec(l.search))) q.push(m[1]);
    return l.origin + l.pathname + (q.length ? '?' + q.join('&') : '');
  }

  function send(name, props) {
    if (optedOut || (!debug && (local || nav.webdriver))) return;
    var body = { n: String(name), u: pageUrl(), d: domain };
    if (firstView && (name === 'pageview' || name === '404')) { body.r = d.referrer || null; firstView = false; }
    if (props && typeof props === 'object') body.p = props;
    var json = JSON.stringify(body);
    if (debug) console.log('[tallykeeper]', body);
    if (nav.sendBeacon && nav.sendBeacon(endpoint, json)) return;
    if (w.fetch) w.fetch(endpoint, { method: 'POST', body: json, keepalive: true, credentials: 'omit' })['catch'](function () {});
  }

  function pageview() {
    if (l.pathname === lastPath) return;
    lastPath = l.pathname;
    send('pageview');
  }

  // Public API: tallykeeper('Signup', { plan: 'pro' })
  var queued = (w.tallykeeper && w.tallykeeper.q) || [];
  w.tallykeeper = function (name, props) { send(name, props); };
  for (var i = 0; i < queued.length; i++) send(queued[i][0], queued[i][1]);

  // Single-page apps.
  var push = history.pushState;
  if (push) {
    history.pushState = function () { push.apply(this, arguments); pageview(); };
    w.addEventListener('popstate', pageview);
  }

  // Clicks: data-tk-event="Name" (with data-tk-prop-key="value"), and opt-in
  // outbound links (data-outbound) and file downloads (data-downloads).
  var outbound = s.hasAttribute('data-outbound');
  var downloads = s.hasAttribute('data-downloads') &&
    new RegExp('\\.(' + (attr('data-downloads') || 'pdf|zip|dmg|exe|msi|pkg|apk|csv|xlsx?|docx?|pptx?|mp3|mp4|gz|tgz|7z|rar|epub').replace(/,/g, '|') + ')$', 'i');

  function onClick(e) {
    if (e.type === 'auxclick' && e.button !== 1) return;
    var t = e.target, el = t && t.closest && t.closest('[data-tk-event]');
    if (el) {
      var props = {}, a = el.attributes;
      for (var j = 0; j < a.length; j++) {
        if (a[j].name.indexOf('data-tk-prop-') === 0) props[a[j].name.slice(13)] = a[j].value;
      }
      send(el.getAttribute('data-tk-event'), props);
    }
    var link = t && t.closest && t.closest('a[href]');
    if (!link || !/^https?:$/.test(link.protocol)) return;
    var url = link.origin + link.pathname;
    if (downloads && downloads.test(link.pathname)) send('File Download', { url: url });
    else if (outbound && link.host !== l.host) send('Outbound Link', { url: url });
  }
  d.addEventListener('click', onClick, true);
  d.addEventListener('auxclick', onClick, true);

  // A not-found page (data-404 on its snippet) sends a '404' event with the
  // path instead of a page view, so broken links don't count as pages.
  if (s.hasAttribute('data-404')) { lastPath = l.pathname; send('404', { path: l.pathname }); }
  else pageview();
})();
