'use strict';
const test = require('node:test');
const assert = require('node:assert');
const auth = require('../lib/auth');
const { freshDb } = require('./helpers');

// A request carrying the cookie a Set-Cookie value gave, as keeperkit reads it.
const reqWith = (setCookie) => ({ headers: { cookie: setCookie ? setCookie.split(';')[0] : '' }, socket: {} });
const plain = { headers: {}, socket: {} };

test('the first admin: a setup code in the log, until someone has a password', async () => {
  const { db } = freshDb();
  const first = await auth.setupCode(db, 'admin');
  assert.match(first.setupCode, /\S{6,}/);
  assert.strictEqual(first.user.login, 'admin');
  const { users } = auth.createAuth(db, { secureCookies: false });
  const me = await users.signInWithSetupCode(first.setupCode);
  assert.strictEqual(me.mustSetPassword, true, 'the code signs in only to choose a password');
  const setupSession = users.fromRequest(reqWith(users.cookieFor(plain, me)));
  assert.strictEqual(setupSession.mustSetPassword, true);
  await users.setPassword(me.id, 'a long enough password');
  assert.strictEqual(await auth.setupCode(db, 'admin'), null, 'no more codes once there is a password');
  assert.strictEqual(await users.signInWithSetupCode(first.setupCode), null, 'the code is used up');
  assert.strictEqual((await users.signInWithPassword('admin', 'a long enough password')).id, me.id);
});

test('set-password adds the admin, wants 12 characters, and a new one ends their sessions', async () => {
  const { db } = freshDb();
  await assert.rejects(auth.setPassword(db, 'admin', 'too short'), { code: 'password_too_short' });
  const admin = await auth.setPassword(db, 'admin', 'a long enough password');
  assert.strictEqual(admin.role, 'admin');
  const { users } = auth.createAuth(db, { secureCookies: false });
  assert.strictEqual(await users.signInWithPassword('admin', 'wrong password!!'), null);
  assert.strictEqual(await users.signInWithPassword('nobody', 'a long enough password'), null);
  const user = await users.signInWithPassword('Admin', 'a long enough password');
  const req = reqWith(users.cookieFor(plain, user));
  const me = users.fromRequest(req);
  assert.strictEqual(me.login, 'admin');
  assert.ok(me.session.csrf, 'a form token per session');
  await auth.setPassword(db, 'admin', 'another long password');
  assert.strictEqual(users.fromRequest(req), null, 'a new password ends the session');
});

test('only the hash of the session token is stored, and logging out ends that session only', async () => {
  const { db } = freshDb();
  await auth.setPassword(db, 'admin', 'a long enough password');
  const { users } = auth.createAuth(db, { secureCookies: false });
  const user = await users.signInWithPassword('admin', 'a long enough password');
  const a = reqWith(users.cookieFor(plain, user));
  const b = reqWith(users.cookieFor(plain, user));
  const token = a.headers.cookie.split('=')[1];
  assert.ok(!db.prepare('SELECT id FROM sessions').all().some((r) => r.id.includes(token)));
  users.clearCookie(a);
  assert.strictEqual(users.fromRequest(a), null);
  assert.ok(users.fromRequest(b), 'the other browser stays logged in');
});
