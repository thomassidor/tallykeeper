'use strict';
// Notes on a site's chart: what happened when (a deploy, a post, a campaign).

const MAX_TEXT = 200;

function addAnnotation(db, siteId, ts, text, now = Date.now()) {
  text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (!text) throw new Error('an annotation needs some text');
  ts = Number(ts);
  if (!Number.isFinite(ts) || ts < 0) throw new Error('an annotation needs a valid time');
  return Number(db.prepare('INSERT INTO annotations (site_id, ts, text, created_at) VALUES (?, ?, ?, ?)')
    .run(siteId, Math.round(ts), text, now).lastInsertRowid);
}

// In [from, to), oldest first; or the newest `limit` when no range is given.
function listAnnotations(db, siteId, from, to) {
  if (from === undefined) return db.prepare('SELECT * FROM annotations WHERE site_id = ? ORDER BY ts DESC, id DESC LIMIT 50').all(siteId);
  return db.prepare('SELECT * FROM annotations WHERE site_id = ? AND ts >= ? AND ts < ? ORDER BY ts, id').all(siteId, from, to);
}

function removeAnnotation(db, siteId, id) {
  db.prepare('DELETE FROM annotations WHERE site_id = ? AND id = ?').run(siteId, Number(id));
}

// A time from the API: ms since epoch, or an ISO 8601 string. Missing: now.
function parseTime(v, now) {
  if (v === undefined || v === null || v === '') return now;
  if (typeof v === 'number') return v;
  const t = Date.parse(String(v));
  if (Number.isNaN(t)) throw new Error('ts must be ms since epoch or an ISO 8601 time');
  return t;
}

module.exports = { MAX_TEXT, addAnnotation, listAnnotations, removeAnnotation, parseTime };
