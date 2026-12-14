'use strict';
// API tokens: 'read' tokens read the stats API (counts only, like the
// dashboard), 'annotate' tokens may only add chart annotations (for a deploy
// script). A token is shown once when it is made; only its hash is stored.

const crypto = require('node:crypto');

const SCOPES = { read: 'Read stats', annotate: 'Add annotations' };

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createToken(db, name, scope, now = Date.now()) {
  name = String(name || '').trim().slice(0, 80);
  if (!name) throw new Error('a token needs a name');
  if (!SCOPES[scope]) throw new Error('a token can read stats or add annotations');
  const token = `tkt_${crypto.randomBytes(32).toString('base64url')}`;
  db.prepare('INSERT INTO api_tokens (name, scope, token_hash, created_at) VALUES (?, ?, ?, ?)').run(name, scope, sha(token), now);
  return token;
}

function listTokens(db) {
  return db.prepare('SELECT id, name, scope, created_at, last_used_at FROM api_tokens ORDER BY created_at, id').all();
}

function removeToken(db, id) {
  db.prepare('DELETE FROM api_tokens WHERE id = ?').run(Number(id));
}

// The token from an 'Authorization: Bearer tkt_…' header, if it is valid for
// scope. Marks it used (at most once a minute, to spare the writes).
function checkToken(db, header, scope, now = Date.now()) {
  const m = /^Bearer\s+(tkt_[A-Za-z0-9_-]{20,})\s*$/.exec(String(header || ''));
  if (!m) return null;
  const row = db.prepare('SELECT id, name, scope, last_used_at FROM api_tokens WHERE token_hash = ?').get(sha(m[1]));
  if (!row || row.scope !== scope) return null;
  if (!row.last_used_at || now - row.last_used_at > 60e3) db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now, row.id);
  return row;
}

module.exports = { SCOPES, createToken, listTokens, removeToken, checkToken };
