'use strict';
// Share links: /share/<token> shows one site's dashboard, read-only and
// without a login, to whoever has the link. A live feed is a share link of
// another kind: /live/<token> answers the live visitor count as JSON, for one
// site or, with no site, for all of them. Like API tokens, a link is shown
// once when it is made and only its hash is stored, so it can be revoked but
// not shown again.

const keys = require('./keys');

const KINDS = { dashboard: 'share', live: 'live' };

// siteId null makes a live feed of all sites.
function createShare(db, siteId, name, now = Date.now(), kind = 'dashboard') {
  name = String(name || '').trim().slice(0, 80);
  if (!KINDS[kind]) throw new Error('unknown kind of link');
  if (!name) throw new Error(kind === 'live' ? 'a live feed needs a name' : 'a share link needs a name');
  if (siteId == null && kind !== 'live') throw new Error('a share link is for one site');
  return keys.tokensOf(db).create({ kind: KINDS[kind], name, subject: siteId == null ? null : String(siteId) }).token;
}

function listShares(db, siteId, kind = 'dashboard') {
  return keys.list(db, KINDS[kind], siteId);
}

function removeShare(db, siteId, id) {
  for (const kind of Object.values(KINDS)) keys.revoke(db, kind, id, siteId);
}

// Revokes every link of a site, when it is removed: a new site may get its id.
function removeSiteLinks(db, siteId) {
  for (const kind of Object.values(KINDS)) for (const l of keys.list(db, kind, siteId)) keys.revoke(db, kind, l.id);
}

// The link for a token of this kind, or null. Marks it used (at most once a
// minute).
function findLink(db, token, kind) {
  const t = keys.tokensOf(db).find(String(token || ''), { kind: KINDS[kind] });
  return t && { id: t.id, site_id: t.subject == null ? null : Number(t.subject) };
}

const siteById = (db, id) => db.prepare('SELECT * FROM sites WHERE id = ?').get(id) || null;

// The site a share link shows, or null.
function siteForShare(db, token) {
  const link = findLink(db, token, 'dashboard');
  return link && siteById(db, link.site_id);
}

// What a live feed counts: { site } for one site, { site: null } for all of
// them, or null if the token is no feed.
function feedFor(db, token) {
  const link = findLink(db, token, 'live');
  if (!link) return null;
  if (link.site_id == null) return { site: null };
  const site = siteById(db, link.site_id);
  return site && { site };
}

module.exports = { createShare, listShares, removeShare, removeSiteLinks, siteForShare, feedFor };
