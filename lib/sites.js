'use strict';
// The sites tallykeeper accepts events for.

const crypto = require('node:crypto');
const { normalizeHost, normalizePath, listPathRules } = require('./ingest');

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$|^localhost$/;

// The domain in what someone types or pastes: an address such as
// https://www.example.com/blog is the site example.com.
function domainOf(text) {
  const t = String(text || '').trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  return normalizeHost(t.replace(/[/?#].*$/, '').replace(/:\d+$/, ''));
}

function addSite(db, domain, now = Date.now()) {
  const d = domainOf(domain);
  if (!DOMAIN.test(d)) throw new Error(`not a domain: ${domain} (use a name like example.com)`);
  if (db.prepare('SELECT 1 FROM sites WHERE domain = ?').get(d)) throw new Error(`${d} is already added`);
  const key = `tk_${crypto.randomBytes(24).toString('base64url')}`;
  db.prepare('INSERT INTO sites (domain, api_key, created_at) VALUES (?, ?, ?)').run(d, key, now);
  return getSite(db, d);
}

function getSite(db, domain) {
  return db.prepare('SELECT * FROM sites WHERE domain = ?').get(normalizeHost(domain)) || null;
}

// Whether anything was ever counted for the site (and is still kept).
function hasEvents(db, siteId) {
  return !!db.prepare('SELECT 1 FROM events WHERE site_id = ? LIMIT 1').get(siteId);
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
  const site = getSite(db, domain);
  if (!site) return false;
  // its share links and live feeds go too: a site added later may get its id
  require('./shares').removeSiteLinks(db, site.id);
  return Number(db.prepare('DELETE FROM sites WHERE id = ?').run(site.id).changes) > 0;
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

function removePathRule(db, siteId, id) {
  db.prepare('DELETE FROM path_rules WHERE site_id = ? AND id = ?').run(siteId, Number(id));
}

// A funnel's steps, one per line: a line starting with / is a page path
// (with * wildcards), anything else a custom event name.
const MAX_STEPS = 8;
function parseSteps(text) {
  const steps = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line) => (line.startsWith('/')
    ? { kind: 'path', match: normalizePath(line.slice(0, 200)) }
    : { kind: 'event', match: line.slice(0, 64) }));
  if (steps.length < 2) throw new Error('a funnel needs at least 2 steps, one per line');
  if (steps.length > MAX_STEPS) throw new Error(`a funnel has at most ${MAX_STEPS} steps`);
  return steps;
}

function addFunnel(db, siteId, name, stepsText) {
  name = String(name || '').trim().slice(0, 80);
  if (!name) throw new Error('a funnel needs a name');
  const steps = parseSteps(stepsText);
  db.prepare('INSERT INTO funnels (site_id, name, steps) VALUES (?, ?, ?)').run(siteId, name, JSON.stringify(steps));
}

function listFunnels(db, siteId) {
  return db.prepare('SELECT * FROM funnels WHERE site_id = ? ORDER BY name, id').all(siteId)
    .map((f) => ({ id: f.id, name: f.name, steps: JSON.parse(f.steps) }));
}

function removeFunnel(db, siteId, id) {
  db.prepare('DELETE FROM funnels WHERE site_id = ? AND id = ?').run(siteId, Number(id));
}

// Adds every listed domain that isn't there yet (TK_SITES). Never removes a
// site: that would delete its data. Returns the domains added.
function ensureSites(db, domains, now = Date.now()) {
  const added = [];
  for (const d of domains) {
    if (!getSite(db, domainOf(d))) added.push(addSite(db, d, now).domain);
  }
  return added;
}

module.exports = { parseSteps, addFunnel, listFunnels, removeFunnel, addPathRule, listPathRules, removePathRule, ensureSites, domainOf, addSite, hasEvents, getSite, siteByKey, listSites, removeSite, setRetention, addGoal, listGoals, removeGoal };
