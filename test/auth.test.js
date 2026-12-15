'use strict';
const test = require('node:test');
const assert = require('node:assert');
const auth = require('../lib/auth');
const { freshDb } = require('./helpers');

test('login, session, expiry and logout', async () => {
  const { db } = freshDb();
  assert.throws(() => auth.setPassword(db, 'admin', 'short'));
  auth.setPassword(db, 'admin', 'a long enough password');
  assert.strictEqual(await auth.login(db, 'admin', 'wrong password!!'), null);
  assert.strictEqual(await auth.login(db, 'nobody', 'a long enough password'), null);
  const s = await auth.login(db, 'admin', 'a long enough password', 1000);
  assert.ok(s.token && s.csrf);
  const sess = auth.session(db, s.token, 2000);
  assert.strictEqual(sess.username, 'admin');
  assert.ok(auth.checkCsrf(sess, s.csrf));
  assert.ok(!auth.checkCsrf(sess, 'nope'));
  assert.strictEqual(auth.session(db, s.token, 1000 + 31 * 864e5), null, 'expired');
  auth.logout(db, s.token);
  assert.strictEqual(auth.session(db, s.token, 2000), null);
});

test('a new password ends existing sessions', async () => {
  const { db } = freshDb();
  auth.setPassword(db, 'admin', 'a long enough password');
  const s = await auth.login(db, 'admin', 'a long enough password');
  auth.setPassword(db, 'admin', 'another long password');
  assert.strictEqual(auth.session(db, s.token), null);
});

test('only the hash of the session token is stored', async () => {
  const { db } = freshDb();
  auth.setPassword(db, 'admin', 'a long enough password');
  const s = await auth.login(db, 'admin', 'a long enough password');
  assert.ok(!db.prepare('SELECT token_hash FROM sessions').get().token_hash.includes(s.token));
});

test('a password can be set from a hash, and an unchanged hash keeps sessions', async () => {
  const { db } = freshDb();
  const hash = auth.hashPassword('a long enough password');
  assert.throws(() => auth.setPasswordHash(db, 'admin', 'plaintext'));
  assert.strictEqual(auth.setPasswordHash(db, 'admin', hash), true);
  const s = await auth.login(db, 'admin', 'a long enough password');
  assert.ok(s);
  assert.strictEqual(auth.setPasswordHash(db, 'admin', hash), false);
  assert.ok(auth.session(db, s.token), 'a restart with the same hash keeps logins');
  auth.setPasswordHash(db, 'admin', auth.hashPassword('another long password'));
  assert.strictEqual(auth.session(db, s.token), null);
});
