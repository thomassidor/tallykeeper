// tallykeeper dashboard: bar widths and the chart's hover/keyboard readout.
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
});
