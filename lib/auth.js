'use strict';
// The dashboard login, on keeperkit: admin accounts with a password, passkeys
// next to it (the password stays as a fallback), and sessions kept in the
// database, one per browser, with a form token each. The session cookie is
// strictly necessary for the login to work, so it needs no consent. A second
// cookie, set only by logging in, marks the browser as one that has done so
// before, so that strangers guessing at the password don't hold it up.
//
// The first admin signs in once with a setup code that the server prints in
// its log, and chooses their password; `tallykeeper admin set-password` sets
// one from the command line. Password checks take turns, so guesses sent all
// at once can't run the server out of memory.

const crypto = require('node:crypto');
const { createUsers, createStoredSessions, createSignInLimit } = require('keeperkit/auth');

const SESSION_DAYS = 30;
const MIN_PASSWORD = 12;
const SECRET_KEY = 'auth_secret';

// The secret behind the setup codes and the known-browser cookie, made the first
// time. Backups leave it out.
function secretOf(db) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SECRET_KEY);
  if (row) return row.value;
  const secret = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(SECRET_KEY, secret);
  return secret;
}

// keeperkit's users, sessions and passkeys for this database, and the limit on
// guessing at a login, which it keeps in memory. One per server.
function createAuth(db, { secureCookies = true, trustProxy = false, now = Date.now } = {}) {
  const secret = secretOf(db);
  const sessions = createStoredSessions({
    db, cookieName: secureCookies ? '__Host-tk_session' : 'tk_session', days: SESSION_DAYS, sameSite: 'Strict', secure: secureCookies,
  });
  const users = createUsers(db, {
    secret, sessions, roles: ['admin'], days: SESSION_DAYS, minPasswordLength: MIN_PASSWORD,
    passkeys: { name: 'tallykeeper' },
  });
  const signIns = createSignInLimit({
    secret, trustProxy, cookieName: secureCookies ? '__Host-tk_known' : 'tk_known', sameSite: 'Strict', secure: secureCookies, now,
  });
  return { users, sessions, signIns };
}

// Sets the password of a login name, adding the admin if there is none yet.
// Their other sessions end. Their passkeys keep working, unless removePasskeys.
async function setPassword(db, login, password, { removePasskeys = false } = {}) {
  const { users } = createAuth(db);
  const user = users.list().find((u) => u.login === String(login).trim().toLowerCase());
  if (user) return users.setPassword(user.id, password, { removePasskeys });
  return (await users.add({ name: login, role: 'admin', login, password })).user;
}

// At start: while no admin has a password, a setup code for the first one
// (login name TK_ADMIN_USERNAME, default admin), to show in the log. Null once
// there is one.
async function setupCode(db, login = 'admin') {
  return createAuth(db).users.ensureAdmin({ login, name: login });
}

module.exports = { createAuth, setPassword, setupCode, MIN_PASSWORD };
