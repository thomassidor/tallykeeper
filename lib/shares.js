'use strict';
// Share links: /share/<token> shows one site's dashboard, read-only and
// without a login, to whoever has the link. A live feed is a share link of
// another kind: /live/<token> answers the live visitor count as JSON, for one
// site or, with no site, for all of them. Like API tokens, a link is shown
// once when it is made and only its hash is stored, so it can be revoked but
// not shown again.

const crypto = require('node:crypto');

const KINDS = { dashboard: 'tks', live: 'tkl' };

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// siteId null makes a live feed of all sites.
function createShare(db, siteId, name, now = Date.now(), kind = 'dashboard') {
  name = String(name || '').trim().slice(0, 80);
  if (!KINDS[kind]) throw new Error('unknown kind of link');
  if (!name) throw new Error(kind === 'live' ? 'a live feed needs a name' : 'a share link needs a name');
  if (siteId == null && kind !== 'live') throw new Error('a share link is for one site');
  const token = `${KINDS[kind]}_${crypto.randomBytes(32).toString('base64url')}`;
  db.prepare('INSERT INTO share_links (site_id, name, token_hash, created_at, kind) VALUES (?, ?, ?, ?, ?)').run(siteId, name, sha(token), now, kind);
  return token;
}

function listShares(db, siteId, kind = 'dashboard') {
  return db.prepare('SELECT id, name, created_at, last_used_at FROM share_links WHERE site_id IS ? AND kind = ? ORDER BY created_at, id').all(siteId, kind);
}

function removeShare(db, siteId, id) {
  db.prepare('DELETE FROM share_links WHERE id = ? AND site_id IS ?').run(Number(id), siteId);
}

// The link row for a token of this kind, or null. Marks it used (at most once
// a minute).
function findLink(db, token, now, kind) {
  if (!KINDS[kind] || !new RegExp(`^${KINDS[kind]}_[A-Za-z0-9_-]{40,}$`).test(String(token || ''))) return null;
  const link = db.prepare('SELECT id, site_id, last_used_at FROM share_links WHERE token_hash = ? AND kind = ?').get(sha(token), kind);
  if (!link) return null;
  if (!link.last_used_at || now - link.last_used_at > 60e3) db.prepare('UPDATE share_links SET last_used_at = ? WHERE id = ?').run(now, link.id);
  return link;
}

const siteById = (db, id) => db.prepare('SELECT * FROM sites WHERE id = ?').get(id) || null;

// The site a share link shows, or null.
function siteForShare(db, token, now = Date.now()) {
  const link = findLink(db, token, now, 'dashboard');
  return link && siteById(db, link.site_id);
}

// What a live feed counts: { site } for one site, { site: null } for all of
// them, or null if the token is no feed.
function feedFor(db, token, now = Date.now()) {
  const link = findLink(db, token, now, 'live');
  if (!link) return null;
  if (link.site_id == null) return { site: null };
  const site = siteById(db, link.site_id);
  return site && { site };
}

module.exports = { createShare, listShares, removeShare, siteForShare, feedFor };
