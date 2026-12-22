'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createServer } = require('../lib/server');
const auth = require('../lib/auth');
const { freshDb } = require('./helpers');

// The limit on wrong logins, on keeperkit: by address and by login name.

const PASSWORD = 'a long enough password';

async function start(opts = {}) {
  const { db } = freshDb();
  await auth.setPassword(db, 'admin', PASSWORD);
  const t = { clock: Date.now() };
  const server = createServer({ db, secureCookies: false, trustProxy: 'all', now: () => t.clock, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = (ip, password, cookie) => fetch(`${base}/login`, { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base, 'X-Forwarded-For': ip, ...(cookie ? { Cookie: cookie } : {}) },
    body: new URLSearchParams({ username: 'admin', password }).toString() });
  return Object.assign(t, { base, login, close: () => new Promise((r) => server.close(r)) });
}

const cookieOf = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
const pair = (setCookie) => setCookie.split(';')[0];

test('wrong passwords from many addresses slow the login down, but not a known browser', async () => {
  const t = await start();
  try {
    const known = pair(cookieOf(await t.login('198.51.100.1', PASSWORD), 'tk_known'));
    const guess = async (from, n) => (await Promise.all(Array.from({ length: n }, (_, i) => t.login(`203.0.113.${from + i}`, 'wrong password here')))).map((r) => r.status);
    assert.deepStrictEqual([...await guess(1, 10), ...await guess(11, 10)], Array(20).fill(401), '20 wrong tries, each from its own address');
    const held = await t.login('203.0.113.21', 'wrong password here');
    assert.strictEqual(held.status, 429, 'the next address must wait');
    assert.match(await held.text(), /Wait (30|2\d) s/);
    assert.strictEqual((await t.login('203.0.113.22', PASSWORD)).status, 429, 'a new browser at a new address waits too');

    assert.strictEqual((await t.login('203.0.113.23', PASSWORD, known)).status, 303, 'the known browser gets in from a new address');
    assert.strictEqual((await t.login('203.0.113.1', PASSWORD, known)).status, 303, 'and from one that guessed');
    assert.strictEqual((await t.login('198.51.100.1', PASSWORD)).status, 303, 'so does an address that logged in before');
    const forged = `tk_known=${'A'.repeat(22)}.${t.clock + 1e9}.${'B'.repeat(43)}`;
    assert.strictEqual((await t.login('203.0.113.24', PASSWORD, forged)).status, 429, 'a made-up cookie is not known');

    t.clock += 31e3;
    assert.strictEqual((await t.login('203.0.113.22', PASSWORD)).status, 303, 'slower, never locked');
  } finally {
    await t.close();
  }
});

test('behind a proxy the limit sees the address the proxy saw, not what the caller wrote', async () => {
  const t = await start();
  try {
    assert.strictEqual((await t.login('192.0.2.1, 203.0.113.5', 'wrong password here')).status, 401);
    assert.strictEqual((await t.login('192.0.2.2, 203.0.113.5', 'wrong password here')).status, 429, 'a new made-up address does not help');
    assert.strictEqual((await t.login('192.0.2.1, 203.0.113.6', 'wrong password here')).status, 401, 'another visitor through the same proxy is not held back');
  } finally {
    await t.close();
  }
  const direct = await start({ trustProxy: ['192.0.2.99'] });
  try {
    assert.strictEqual((await direct.login('203.0.113.5', 'wrong password here')).status, 401);
    assert.strictEqual((await direct.login('203.0.113.6', 'wrong password here')).status, 429, 'the header counts only from a trusted proxy');
  } finally {
    await direct.close();
  }
});

test('a login sets the session and the known-browser cookie, and the second signs nobody in', async () => {
  const t = await start({ secureCookies: true });
  try {
    const wrong = await t.login('203.0.113.1', 'wrong password here');
    assert.deepStrictEqual(wrong.headers.getSetCookie(), []);
    const res = await t.login('203.0.113.2', PASSWORD);
    assert.strictEqual(res.status, 303);
    assert.strictEqual(res.headers.getSetCookie().length, 2);
    const known = cookieOf(res, '__Host-tk_known');
    for (const flag of [/; Path=\/(;|$)/, /; HttpOnly/, /; Secure/, /; SameSite=Strict/, /; Max-Age=31536000/]) assert.match(known, flag);
    assert.doesNotMatch(known, /admin/);
    const home = (cookie) => fetch(`${t.base}/`, { redirect: 'manual', headers: { Cookie: cookie } });
    assert.strictEqual((await home(pair(cookieOf(res, '__Host-tk_session')))).status, 200);
    assert.strictEqual((await home(pair(known))).headers.get('location'), '/login');
  } finally {
    await t.close();
  }
});
