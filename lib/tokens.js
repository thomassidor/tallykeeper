'use strict';
// API tokens: 'read' tokens read the stats API (counts only, like the
// dashboard), 'annotate' tokens may only add chart annotations (for a deploy
// script). A token is shown once when it is made; only its hash is stored
// (lib/keys.js).

const keys = require('./keys');

const SCOPES = { read: 'Read stats', annotate: 'Add annotations' };

function createToken(db, name, scope) {
  name = String(name || '').trim().slice(0, 80);
  if (!name) throw new Error('a token needs a name');
  if (!SCOPES[scope]) throw new Error('a token can read stats or add annotations');
  return keys.tokensOf(db).create({ kind: 'api', name, scope }).token;
}

function listTokens(db) {
  return keys.list(db, 'api');
}

// Whether there was one.
function removeToken(db, id) {
  return keys.revoke(db, 'api', id);
}

// The token from an 'Authorization: Bearer tkt_…' header, if it is valid for
// scope. Marks it used (at most once a minute, to spare the writes).
function checkToken(db, header, scope) {
  const m = /^Bearer\s+(tkt_[A-Za-z0-9_-]{20,})\s*$/.exec(String(header || ''));
  if (!m) return null;
  const t = keys.tokensOf(db).find(m[1], { kind: 'api', scope });
  return t && { id: t.id, name: t.name, scope: t.scope };
}

module.exports = { SCOPES, createToken, listTokens, removeToken, checkToken };
