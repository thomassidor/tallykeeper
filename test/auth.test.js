'use strict';
const test = require('node:test');
const assert = require('node:assert');
const auth = require('../lib/auth');
const { freshDb } = require('./helpers');

test('login, session, expiry and logout', () => {
  const { db } = freshDb();
  assert.throws(() => auth.setPassword(db, 'admin', 'short'));
  auth.setPassword(db, 'admin', 'a long enough password');
  assert.strictEqual(auth.login(db, 'admin', 'wrong password!!'), null);
  assert.strictEqual(auth.login(db, 'nobody', 'a long enough password'), null);
  const s = auth.login(db, 'admin', 'a long enough password', 1000);
  assert.ok(s.token && s.csrf);
  const sess = auth.session(db, s.token, 2000);
  assert.strictEqual(sess.username, 'admin');
  assert.ok(auth.checkCsrf(sess, s.csrf));
  assert.ok(!auth.checkCsrf(sess, 'nope'));
  assert.strictEqual(auth.session(db, s.token, 1000 + 31 * 864e5), null, 'expired');
  auth.logout(db, s.token);
  assert.strictEqual(auth.session(db, s.token, 2000), null);
});

test('a new password ends existing sessions', () => {
  const { db } = freshDb();
  auth.setPassword(db, 'admin', 'a long enough password');
  const s = auth.login(db, 'admin', 'a long enough password');
  auth.setPassword(db, 'admin', 'another long password');
  assert.strictEqual(auth.session(db, s.token), null);
});

test('only the hash of the session token is stored', () => {
  const { db } = freshDb();
  auth.setPassword(db, 'admin', 'a long enough password');
  const s = auth.login(db, 'admin', 'a long enough password');
  assert.ok(!db.prepare('SELECT token_hash FROM sessions').get().token_hash.includes(s.token));
});
