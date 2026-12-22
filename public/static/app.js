// tallykeeper dashboard: bar widths, the chart's hover/keyboard readout, live
// counts, and passkeys (WebAuthn) on the login and settings pages.
'use strict';
document.addEventListener('DOMContentLoaded', function () {
  document.querySelectorAll('.bar[data-w]').forEach(function (el) {
    el.style.width = Math.max(0, Math.min(100, Number(el.dataset.w))) + '%';
  });

  // The live visitor counts refresh every 30 seconds while the page is shown.
  // On the start page /live also carries one count per site card.
  var live = document.querySelector('[data-live]');
  function setLive(el, n) {
    el.querySelector('b').textContent = n.toLocaleString('en-US');
    if (el.dataset.live) {
      el.lastChild.textContent = n === 1 ? (el.dataset.one || ' visitor now') : (el.dataset.many || ' visitors now');
    }
    el.classList.toggle('zero', n === 0);
  }
  if (live) {
    setInterval(function () {
      if (document.hidden) return;
      fetch(live.dataset.live, { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          if (!j) return;
          setLive(live, j.visitors);
          document.querySelectorAll('[data-live-site]').forEach(function (el) {
            var n = j.sites && j.sites[el.dataset.liveSite];
            if (typeof n === 'number') setLive(el, n);
          });
        })
        .catch(function () {});
    }, 30000);
  }

  // Logging in needs a Secure cookie, which browsers keep only over HTTPS (or on this machine).
  var needsHttps = document.querySelector('[data-needs-https]');
  if (needsHttps && !window.isSecureContext) needsHttps.hidden = false;

  // The first setup suggests the browser's own time zone.
  var zone = document.querySelector('[data-guess-zone]');
  if (zone) {
    var mine = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (Array.prototype.some.call(zone.options, function (o) { return o.value === mine; })) zone.value = mine;
  }

  // A new site's settings wait for its first visit.
  var waiting = document.querySelector('[data-waiting]');
  if (waiting) {
    var poll = setInterval(function () {
      if (document.hidden) return;
      fetch(waiting.dataset.waiting, { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          if (!j || !j.counted) return;
          clearInterval(poll);
          waiting.hidden = true;
          document.querySelector('[data-counted]').hidden = false;
        })
        .catch(function () {});
    }, 3000);
  }

  document.querySelectorAll('[data-chart]').forEach(function (fig) {
    var data = JSON.parse(fig.querySelector('script[type="application/json"]').textContent);
    var svg = fig.querySelector('svg');
    var hit = svg.querySelector('.hit');
    var cross = svg.querySelector('.crosshair');
    var dots = svg.querySelectorAll('.dot');
    var tip = fig.querySelector('.tooltip');
    var current = -1;

    function show(i) {
      current = i;
      var x = data.xs[i];
      cross.setAttribute('x1', x); cross.setAttribute('x2', x);
      cross.setAttribute('visibility', 'visible');
      data.series.forEach(function (s, k) {
        dots[k].setAttribute('cx', x); dots[k].setAttribute('cy', s.ys[i]);
        dots[k].setAttribute('visibility', 'visible');
      });
      tip.textContent = '';
      var t = document.createElement('div'); t.className = 't'; t.textContent = data.labels[i]; tip.appendChild(t);
      data.series.forEach(function (s) {
        var r = document.createElement('div'); r.className = 'r';
        var key = document.createElement('i'); key.className = 'key ' + s.cls;
        var b = document.createElement('b'); b.textContent = s.values[i].toLocaleString('en-US');
        var n = document.createElement('span'); n.textContent = s.label;
        r.append(key, b, n); tip.appendChild(r);
      });
      (data.notes && data.notes[i] || []).forEach(function (text) {
        var nt = document.createElement('div'); nt.className = 'n'; nt.textContent = '▾ ' + text; tip.appendChild(nt);
      });
      tip.hidden = false;
      var scale = svg.getBoundingClientRect().width / data.W;
      var px = x * scale;
      var w = tip.offsetWidth;
      tip.style.left = (px + 12 + w > svg.clientWidth ? px - 12 - w : px + 12) + 'px';
    }
    function hide() {
      current = -1;
      cross.setAttribute('visibility', 'hidden');
      dots.forEach(function (d) { d.setAttribute('visibility', 'hidden'); });
      tip.hidden = true;
    }
    function nearest(clientX) {
      var rect = svg.getBoundingClientRect();
      var x = (clientX - rect.left) * (data.W / rect.width);
      var best = 0;
      for (var i = 1; i < data.xs.length; i++) if (Math.abs(data.xs[i] - x) < Math.abs(data.xs[best] - x)) best = i;
      return best;
    }
    hit.addEventListener('pointermove', function (e) { show(nearest(e.clientX)); });
    hit.addEventListener('pointerleave', hide);
    hit.addEventListener('focus', function () { show(current < 0 ? data.xs.length - 1 : current); });
    hit.addEventListener('blur', hide);
    hit.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') { show(Math.max(0, current - 1)); e.preventDefault(); }
      if (e.key === 'ArrowRight') { show(Math.min(data.xs.length - 1, current + 1)); e.preventDefault(); }
      if (e.key === 'Escape') { hide(); }
    });
  });

  // Passkeys. The server speaks JSON with binary fields as base64url.
  var webauthn = window.PublicKeyCredential && navigator.credentials;
  function b64u(buf) {
    var s = '', bytes = new Uint8Array(buf);
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function unb64u(s) {
    var bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  function postJson(url, body) {
    return fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'failed'); return j; }); });
  }
  function fail(el, err) {
    if (err && (err.name === 'NotAllowedError' || err.name === 'AbortError')) return; // cancelled
    el.textContent = (err && err.message) || 'That didn\'t work.';
    el.hidden = false;
  }

  var login = document.querySelector('[data-passkey-login]');
  if (login && webauthn) {
    login.hidden = false;
    var loginErr = login.querySelector('.error');
    login.querySelector('button').addEventListener('click', function () {
      loginErr.hidden = true;
      postJson('/login/passkey/options', {}).then(function (o) {
        o.challenge = unb64u(o.challenge);
        return navigator.credentials.get({ publicKey: o });
      }).then(function (c) {
        return postJson('/login/passkey', { id: c.id, clientDataJSON: b64u(c.response.clientDataJSON),
          authenticatorData: b64u(c.response.authenticatorData), signature: b64u(c.response.signature) });
      }).then(function (j) { location.href = j.to; }, function (err) { fail(loginErr, err); });
    });
  }

  var add = document.querySelector('[data-passkey-add]');
  if (add) {
    var addErr = document.querySelector('[data-passkey-error]');
    if (!webauthn) { add.hidden = true; addErr.textContent = 'This browser can\'t use passkeys.'; addErr.hidden = false; }
    add.addEventListener('submit', function (e) {
      e.preventDefault();
      addErr.hidden = true;
      var csrf = add.querySelector('[name=_csrf]').value;
      var name = add.querySelector('[name=name]').value;
      postJson('/settings/passkeys/options', { _csrf: csrf }).then(function (o) {
        o.challenge = unb64u(o.challenge);
        o.user.id = unb64u(o.user.id);
        o.excludeCredentials = o.excludeCredentials.map(function (x) { return { type: x.type, id: unb64u(x.id) }; });
        return navigator.credentials.create({ publicKey: o });
      }).then(function (c) {
        return postJson('/settings/passkeys', { _csrf: csrf, name: name, clientDataJSON: b64u(c.response.clientDataJSON),
          attestationObject: b64u(c.response.attestationObject) });
      }).then(function (j) { location.href = j.to; }, function (err) { fail(addErr, err); });
    });
  }
});
