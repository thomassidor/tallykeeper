'use strict';
// The sites tallykeeper accepts events for.

const crypto = require('node:crypto');
const { normalizeHost, normalizePath } = require('./ingest');

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$|^localhost$/;

function addSite(db, domain, now = Date.now()) {
  const d = normalizeHost(domain);
  if (!DOMAIN.test(d)) throw new Error(`not a domain: ${domain}`);
  if (db.prepare('SELECT 1 FROM sites WHERE domain = ?').get(d)) throw new Error(`${d} is already added`);
  const key = `tk_${crypto.randomBytes(24).toString('base64url')}`;
  db.prepare('INSERT INTO sites (domain, api_key, created_at) VALUES (?, ?, ?)').run(d, key, now);
  return getSite(db, d);
}

function getSite(db, domain) {
  return db.prepare('SELECT * FROM sites WHERE domain = ?').get(normalizeHost(domain)) || null;
}

function siteByKey(db, key) {
  if (typeof key !== 'string' || !key.startsWith('tk_')) return null;
  return db.prepare('SELECT id, domain FROM sites WHERE api_key = ?').get(key) || null;
}

function listSites(db) {
  return db.prepare('SELECT * FROM sites ORDER BY domain').all();
}

// Deletes the site and, through ON DELETE CASCADE, all its events and goals.
function removeSite(db, domain) {
  return Number(db.prepare('DELETE FROM sites WHERE domain = ?').run(normalizeHost(domain)).changes) > 0;
}

function setRetention(db, siteId, days) {
  const n = Math.round(Number(days));
  if (!(n >= 1 && n <= 3650)) throw new Error('retention must be 1-3650 days');
  db.prepare('UPDATE sites SET retention_days = ? WHERE id = ?').run(n, siteId);
}

function addGoal(db, siteId, kind, match) {
  if (!['event', 'path'].includes(kind)) throw new Error('goal kind must be event or path');
  match = String(match || '').trim().slice(0, 200);
  if (!match) throw new Error('a goal needs something to match');
  if (kind === 'path' && !match.startsWith('/')) throw new Error('a path goal starts with /');
  if (kind === 'path') match = normalizePath(match);
  db.prepare('INSERT OR IGNORE INTO goals (site_id, kind, match) VALUES (?, ?, ?)').run(siteId, kind, match);
}

function listGoals(db, siteId) {
  return db.prepare('SELECT * FROM goals WHERE site_id = ? ORDER BY kind, match').all(siteId);
}

function removeGoal(db, siteId, goalId) {
  db.prepare('DELETE FROM goals WHERE site_id = ? AND id = ?').run(siteId, Number(goalId));
}

// Path rules: 'exclude' (events on matching paths aren't stored) or 'mask'
// (matching paths are stored as the pattern, so /u/* counts as one page).
function addPathRule(db, siteId, kind, match) {
  if (!['exclude', 'mask'].includes(kind)) throw new Error('a path rule is exclude or mask');
  match = normalizePath(String(match || '').trim().slice(0, 200));
  if (!match || !match.startsWith('/')) throw new Error('a path rule starts with /');
  if (kind === 'mask' && !match.includes('*')) throw new Error('a rule that counts paths as one page needs a *, like /u/*');
  db.prepare('INSERT OR IGNORE INTO path_rules (site_id, kind, match) VALUES (?, ?, ?)').run(siteId, kind, match);
}

function listPathRules(db, siteId) {
  return db.prepare(`SELECT * FROM path_rules WHERE site_id = ? ORDER BY kind = 'exclude' DESC, id`).all(siteId);
}

function removePathRule(db, siteId, id) {
  db.prepare('DELETE FROM path_rules WHERE site_id = ? AND id = ?').run(siteId, Number(id));
}

// Adds every listed domain that isn't there yet (TK_SITES). Never removes a
// site: that would delete its data. Returns the domains added.
function ensureSites(db, domains, now = Date.now()) {
  const added = [];
  for (const d of domains) {
    if (!getSite(db, d)) added.push(addSite(db, d, now).domain);
  }
  return added;
}

module.exports = { addPathRule, listPathRules, removePathRule, ensureSites, addSite, getSite, siteByKey, listSites, removeSite, setRetention, addGoal, listGoals, removeGoal };
