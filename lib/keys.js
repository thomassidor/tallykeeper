'use strict';
// The secret tokens tallykeeper hands out, in keeperkit's tokens table: API
// tokens (tkt_), share links (tks_) and live feeds (tkl_). Each is shown once
// when it is made; only its SHA-256 is stored, so it can be revoked but not
// shown again. A share link or live feed names its site in `subject` (none:
// a live feed of all sites).

const { createTokens } = require('keeperkit/auth');

const KINDS = {
  api: { prefix: 'tkt_', scopes: ['read', 'annotate'] },
  share: { prefix: 'tks_' },
  live: { prefix: 'tkl_' },
};

const all = new WeakMap(); // db -> keeperkit's tokens for it
function tokensOf(db) {
  if (!all.has(db)) all.set(db, createTokens(db, { kinds: KINDS }));
  return all.get(db);
}

// A token's row as the pages show it: times in ms, oldest first.
const row = (t) => ({ id: t.id, name: t.name, scope: t.scope, site_id: t.subject == null ? null : Number(t.subject),
  created_at: Date.parse(t.createdAt), last_used_at: t.lastUsedAt ? Date.parse(t.lastUsedAt) : null });

function list(db, kind, subject) {
  return tokensOf(db).list({ kind, ...(subject !== undefined ? { subject: subject == null ? null : String(subject) } : {}) }).reverse().map(row);
}

// Revokes token `id` if it is of this kind (and subject, when given).
function revoke(db, kind, id, subject) {
  const t = tokensOf(db).get(Number(id));
  if (!t || t.kind !== kind || t.revokedAt) return false;
  if (subject !== undefined && t.subject !== (subject == null ? null : String(subject))) return false;
  tokensOf(db).revoke(t.id);
  return true;
}

module.exports = { tokensOf, list, revoke, KINDS };
