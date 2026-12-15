'use strict';
// The dashboard login: one or more admin accounts with scrypt passwords, and
// server-side sessions. The session cookie is strictly necessary for the
// login to work, so it needs no consent.

const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);

const SESSION_DAYS = 30;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32, SCRYPT);
  // ':' separated, not '$', so the hash survives Docker compose's $ interpolation.
  return `scrypt:${SCRYPT.N}:${SCRYPT.r}:${SCRYPT.p}:${salt.toString('base64')}:${hash.toString('base64')}`;
}

// Async, so the hash runs off the event loop and a login never stalls ingest.
async function verifyPassword(password, stored) {
  const [alg, N, r, p, salt, hash] = String(stored).split(/[$:]/); // '$' is the old format
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const got = await scrypt(String(password), Buffer.from(salt, 'base64'), expected.length,
    { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return crypto.timingSafeEqual(got, expected);
}

function setPassword(db, username, password) {
  checkNewPassword(password);
  const hash = hashPassword(password);
  db.prepare(`INSERT INTO users (username, password_hash) VALUES (?, ?)
              ON CONFLICT (username) DO UPDATE SET password_hash = excluded.password_hash`).run(username, hash);
  // A new password logs out every existing session of that user.
  db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ?)').run(username);
}

// Sets a user's password from an existing hash (TK_ADMIN_PASSWORD_HASH), so a
// deployment never needs the plain password. Ends that user's sessions only
// when the hash actually changed.
function setPasswordHash(db, username, hash) {
  const parts = String(hash || '').split(/[$:]/);
  if (parts.length !== 6 || parts[0] !== 'scrypt') throw new Error('not a hash from `tallykeeper admin hash-password`');
  const row = db.prepare('SELECT password_hash FROM users WHERE username = ?').get(username);
  if (row && row.password_hash === hash) return false;
  db.prepare(`INSERT INTO users (username, password_hash) VALUES (?, ?)
              ON CONFLICT (username) DO UPDATE SET password_hash = excluded.password_hash`).run(username, hash);
  db.prepare('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ?)').run(username);
  return true;
}

function checkNewPassword(password) {
  if (typeof password !== 'string' || password.length < 12) throw new Error('use a password of at least 12 characters');
}

function hasUsers(db) {
  return !!db.prepare('SELECT 1 FROM users LIMIT 1').get();
}

// A dummy hash to spend the same time when the username doesn't exist.
const DUMMY = hashPassword(crypto.randomBytes(16).toString('hex'));

async function login(db, username, password, now = Date.now()) {
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || ''));
  const ok = await verifyPassword(String(password || ''), user ? user.password_hash : DUMMY);
  if (!user || !ok) return null;
  return createSession(db, user.id, now);
}

// A new login session for a user, after a password or a passkey.
function createSession(db, userId, now = Date.now()) {
  const token = crypto.randomBytes(32).toString('base64url');
  const csrf = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO sessions (token_hash, user_id, csrf, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha(token), userId, csrf, now + SESSION_DAYS * 864e5);
  return { token, csrf, maxAge: SESSION_DAYS * 86400 };
}

function session(db, token, now = Date.now()) {
  if (!token) return null;
  const s = db.prepare(`SELECT s.csrf, s.expires_at, u.id AS user_id, u.username
                        FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(sha(token));
  if (!s || s.expires_at <= now) return null;
  return s;
}

function logout(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
}

function checkCsrf(sess, given) {
  if (!sess || typeof given !== 'string') return false;
  const a = Buffer.from(sess.csrf);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sha(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

module.exports = { hashPassword, verifyPassword, setPassword, setPasswordHash, checkNewPassword, hasUsers, login, createSession, session, logout, checkCsrf };
