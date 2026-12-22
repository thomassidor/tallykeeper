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
  var started = false, firstView = true, lastPath = null;

  // The snippet is on the page twice: count it once.
  var before = w.tallykeeper;
  if (before && before.site === domain) return;

  // Nothing that goes wrong in here may reach the page.
  function safe(fn) {
    return function () {
      try { fn.apply(null, arguments); } catch (err) { if (debug) console.error('[tallykeeper]', err); }
    };
  }

  // The page URL without its query string, except UTM campaign parameters,
  // so tokens, emails or search terms in URLs never leave the browser.
  function pageUrl() {
    var q = [], m, re = /[?&](utm_(?:source|medium|campaign)=[^&#]*)/g;
    while ((m = re.exec(l.search))) q.push(m[1]);
    return l.origin + l.pathname + (q.length ? '?' + q.join('&') : '');
  }

  // fetch with keepalive outlives the page like sendBeacon does, and can leave
  // out the cookies and the query string that a beacon's headers carry.
  function post(body) {
    if (optedOut || (!debug && (local || nav.webdriver))) return;
    var json = JSON.stringify(body);
    if (debug) console.log('[tallykeeper]', body);
    if (w.fetch && w.Request && 'keepalive' in w.Request.prototype) {
      w.fetch(endpoint, { method: 'POST', body: json, keepalive: true, credentials: 'omit', referrerPolicy: 'strict-origin' })['catch'](function () {});
    } else if (nav.sendBeacon) nav.sendBeacon(endpoint, json);
  }

  // The referrer goes as its origin only: the server keeps just the host.
  function send(name, props) {
    var body = { n: String(name), u: pageUrl(), d: domain };
    if (firstView && (name === 'pageview' || name === '404')) {
      body.r = (/^https?:\/\/[^/?#]+/.exec(d.referrer) || [null])[0];
      firstView = false;
    }
    if (props && typeof props === 'object') body.p = props;
    post(body);
  }

  // Engagement: the time a page is shown and in use (input in the last 30
  // seconds), and how far down it was scrolled, in steps of 10%. It is sent
  // when the page is hidden or left, and added to that page view. Only the
  // percentage leaves the browser, not the window or page size.
  var viewed = null, engaged = 0, tickAt = 0, shown = false, scroll = 0, sentScroll = 0, measuring = 0;
  function tick() {
    var now = Date.now();
    if (shown && tickAt) engaged += Math.max(0, Math.min(now - tickAt, 30000));
    tickAt = now;
  }
  function measure() {
    var h = d.documentElement;
    measuring = 0;
    if (!h) return;
    var total = Math.max(h.scrollHeight, d.body ? d.body.scrollHeight : 0);
    var p = total ? Math.min(100, Math.round(((w.scrollY || h.scrollTop || 0) + (w.innerHeight || h.clientHeight)) / total * 10) * 10) : 100;
    if (p > scroll) scroll = p;
  }
  function flush() {
    if (!viewed) return;
    tick(); measure();
    var e = Math.round(engaged / 1000) * 1000;
    if (e < 1000 && scroll <= sentScroll) return;
    post({ n: 'engagement', u: viewed, d: domain, e: e, s: scroll });
    engaged = 0; sentScroll = scroll;
  }
  // Reading the page's height can make the browser lay it out, so a scroll is
  // measured a few times a second, not at every step.
  function track(e) {
    if (e.type === 'scroll' && !measuring) measuring = setTimeout(safe(measure), 200);
    tick();
  }

  function pageview() {
    if (!started || l.pathname === lastPath) return;
    flush();
    lastPath = l.pathname;
    send('pageview');
    viewed = pageUrl(); engaged = 0; scroll = 0; sentScroll = 0; tickAt = Date.now();
  }

  // Public API: tallykeeper('Signup', { plan: 'pro' }). Events from before the
  // page view wait for it, since the visit's referrer comes with it.
  var queued = (before && before.q) || [];
  var api = safe(function (name, props) {
    if (started) send(name, props); else queued.push([name, props]);
  });
  api.site = domain;
  w.tallykeeper = api;

  // Single-page apps.
  var push = history.pushState, view = safe(pageview);
  if (push) {
    history.pushState = function () { var r = push.apply(this, arguments); view(); return r; };
    w.addEventListener('popstate', view);
  }

  // Clicks: data-tk-event="Name" (with data-tk-prop-key="value"), and opt-in
  // outbound links (data-outbound) and file downloads (data-downloads).
  var outbound = s.hasAttribute('data-outbound');
  var downloads = s.hasAttribute('data-downloads') &&
    (attr('data-downloads') || 'pdf,zip,dmg,exe,msi,pkg,apk,csv,xls,xlsx,doc,docx,ppt,pptx,mp3,mp4,gz,tgz,7z,rar,epub').toLowerCase().split(/[\s,|]+/);

  function onClick(e) {
    if (e.type === 'auxclick' && e.button !== 1) return;
    var t = e.target, el = t && t.closest && t.closest('[data-tk-event]');
    if (el) {
      var props = {}, a = el.attributes;
      for (var j = 0; j < a.length; j++) {
        if (a[j].name.indexOf('data-tk-prop-') === 0) props[a[j].name.slice(13)] = a[j].value;
      }
      api(el.getAttribute('data-tk-event'), props);
    }
    var link = t && t.closest && t.closest('a[href]');
    if (!link || !/^https?:$/.test(link.protocol)) return;
    var url = link.origin + link.pathname, ext = /\.([^./]+)$/.exec(link.pathname);
    if (downloads && ext && downloads.indexOf(ext[1].toLowerCase()) >= 0) api('File Download', { url: url });
    else if (outbound && link.host !== l.host) api('Outbound Link', { url: url });
  }
  d.addEventListener('click', safe(onClick), true);
  d.addEventListener('auxclick', safe(onClick), true);
  var opts = { passive: true, capture: true };
  ['scroll', 'keydown', 'pointerdown', 'pointermove', 'touchstart'].forEach(function (t) { w.addEventListener(t, safe(track), opts); });
  d.addEventListener('visibilitychange', safe(function () {
    if (d.hidden) { flush(); shown = false; } else { shown = true; tickAt = Date.now(); }
  }));
  w.addEventListener('pagehide', safe(flush));

  // A not-found page (data-404 on its snippet) sends a '404' event with the
  // path instead of a page view, so broken links don't count as pages.
  function opened() {
    shown = !d.hidden; lastPath = null;
    if (s.hasAttribute('data-404')) { lastPath = l.pathname; send('404', { path: l.pathname }); }
    else pageview();
  }
  var start = safe(function () {
    started = true;
    opened();
    for (var i = 0; i < queued.length; i++) api(queued[i][0], queued[i][1]);
  });
  // A page the browser loads ahead counts once it is shown, if ever.
  if (d.prerendering) d.addEventListener('prerenderingchange', start, { once: true });
  else start();
  // Back or Forward to a page the browser kept in memory: it is viewed again.
  w.addEventListener('pageshow', safe(function (e) { if (e.persisted) opened(); }));
})();
