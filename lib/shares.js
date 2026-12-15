'use strict';
// Share links: /share/<token> shows one site's dashboard, read-only and
// without a login, to whoever has the link. Like API tokens, a link is shown
// once when it is made and only its hash is stored, so it can be revoked but
// not shown again.

const crypto = require('node:crypto');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const TOKEN = /^tks_[A-Za-z0-9_-]{40,}$/;

function createShare(db, siteId, name, now = Date.now()) {
  name = String(name || '').trim().slice(0, 80);
  if (!name) throw new Error('a share link needs a name');
  const token = `tks_${crypto.randomBytes(32).toString('base64url')}`;
  db.prepare('INSERT INTO share_links (site_id, name, token_hash, created_at) VALUES (?, ?, ?, ?)').run(siteId, name, sha(token), now);
  return token;
}

function listShares(db, siteId) {
  return db.prepare('SELECT id, name, created_at, last_used_at FROM share_links WHERE site_id = ? ORDER BY created_at, id').all(siteId);
}

function removeShare(db, siteId, id) {
  db.prepare('DELETE FROM share_links WHERE id = ? AND site_id = ?').run(Number(id), siteId);
}

// The site a token shows, or null. Marks the link used (at most once a minute).
function siteForShare(db, token, now = Date.now()) {
  if (!TOKEN.test(String(token || ''))) return null;
  const link = db.prepare('SELECT id, site_id, last_used_at FROM share_links WHERE token_hash = ?').get(sha(token));
  if (!link) return null;
  if (!link.last_used_at || now - link.last_used_at > 60e3) db.prepare('UPDATE share_links SET last_used_at = ? WHERE id = ?').run(now, link.id);
  return db.prepare('SELECT * FROM sites WHERE id = ?').get(link.site_id) || null;
}

module.exports = { createShare, listShares, removeShare, siteForShare };
