'use strict';
// Passkey login for the dashboard, next to the password (lib/webauthn.js does
// the cryptography). Passkeys are discoverable, so logging in needs no
// username: the browser offers the passkeys it has for this dashboard.

const webauthn = require('./webauthn');

const CHALLENGE_MS = 5 * 60e3;
const MAX_CHALLENGES = 1000;

// Challenges live in memory for 5 minutes and are used once. A restart
// forgets them, which only means trying again.
function challenges() {
  const open = new Map(); // challenge -> { kind, userId, expires }
  return {
    make(kind, userId = null, now = Date.now()) {
      for (const [c, v] of open) if (v.expires <= now) open.delete(c);
      while (open.size >= MAX_CHALLENGES) open.delete(open.keys().next().value);
      const c = webauthn.challenge();
      open.set(c, { kind, userId, expires: now + CHALLENGE_MS });
      return c;
    },
    // The challenge the browser signed, taken out of the store if it is
    // open and of the right kind.
    take(clientDataJSON, kind, now = Date.now()) {
      let c;
      try { c = JSON.parse(webauthn.fromB64u(clientDataJSON).toString('utf8')).challenge; } catch { return null; }
      const v = typeof c === 'string' && open.get(c);
      if (!v) return null;
      open.delete(c);
      if (v.kind !== kind || v.expires <= now) return null;
      return { challenge: c, userId: v.userId };
    },
  };
}

// What navigator.credentials.create() needs, as JSON (binary as base64url).
function creationOptions(db, user, challenge, rpId) {
  return {
    challenge,
    rp: { id: rpId, name: 'tallykeeper' },
    user: { id: webauthn.b64u(Buffer.from(`tk-user-${user.user_id}`)), name: user.username, displayName: user.username },
    pubKeyCredParams: Object.keys(webauthn.ALGS).map((alg) => ({ type: 'public-key', alg: Number(alg) })),
    excludeCredentials: list(db, user.user_id).map((p) => ({ type: 'public-key', id: p.cred_id })),
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    attestation: 'none',
    timeout: CHALLENGE_MS,
  };
}

function requestOptions(challenge, rpId) {
  return { challenge, rpId, userVerification: 'required', timeout: CHALLENGE_MS };
}

function add(db, userId, name, reg, now = Date.now()) {
  name = String(name || '').trim().slice(0, 80) || 'Passkey';
  const r = db.prepare(`INSERT INTO passkeys (user_id, cred_id, public_key, alg, sign_count, name, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(userId, reg.credId, reg.publicKey, reg.alg, reg.signCount, name, now);
  return Number(r.lastInsertRowid);
}

function list(db, userId) {
  return db.prepare('SELECT id, cred_id, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at, id').all(userId);
}

function remove(db, userId, id) {
  db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(Number(id), userId);
}

// The user a login assertion proves, or an Error.
function verifyLogin(db, body, ch, { origin, rpId, now = Date.now() }) {
  const stored = db.prepare('SELECT * FROM passkeys WHERE cred_id = ?').get(String(body.id || ''));
  if (!stored) throw new Error('this passkey is not registered here');
  const count = webauthn.verifyAssertion(body, stored, { challenge: ch.challenge, origin, rpId });
  db.prepare('UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?').run(count, now, stored.id);
  return stored.user_id;
}

module.exports = { challenges, creationOptions, requestOptions, add, list, remove, verifyLogin };
