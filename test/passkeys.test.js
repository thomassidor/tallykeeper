'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { createServer } = require('../lib/server');
const auth = require('../lib/auth');
const { freshDb, listen } = require('./helpers');

// The dashboard's passkeys, on keeperkit: add one, log in with it, remove it.

// A tiny CBOR encoder, for building what an authenticator sends.
function enc(v) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b;
  };
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [enc(k), enc(x)])]);
  throw new Error('cannot encode');
}

const b64u = (b) => Buffer.from(b).toString('base64url');
const sha = (b) => crypto.createHash('sha256').update(b).digest();

// A software authenticator holding one key: ES256 (P-256) or EdDSA (Ed25519).
function authenticator(kind = 'es256', { rpId = '127.0.0.1', counter = 0 } = {}) {
  const { publicKey, privateKey } = kind === 'es256'
    ? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }) : crypto.generateKeyPairSync('ed25519');
  const jwk = publicKey.export({ format: 'jwk' });
  const cose = kind === 'es256'
    ? new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]])
    : new Map([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(jwk.x, 'base64url')]]);
  const credId = crypto.randomBytes(16);
  let count = counter;
  const ad = (flags, extra = Buffer.alloc(0)) => {
    const c = Buffer.alloc(4); c.writeUInt32BE(count);
    return Buffer.concat([sha(Buffer.from(rpId)), Buffer.from([flags]), c, extra]);
  };
  const client = (type, challenge, origin) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    id: b64u(credId),
    create(challenge, origin, { flags = 0x45 } = {}) {
      const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
      const authData = ad(flags, Buffer.concat([Buffer.alloc(16), len, credId, enc(cose)]));
      const att = enc(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
      return { clientDataJSON: b64u(client('webauthn.create', challenge, origin)), attestationObject: b64u(att) };
    },
    get(challenge, origin, { flags = 0x05, step = 1 } = {}) {
      count += counter ? step : 0;
      const authData = ad(flags);
      const cd = client('webauthn.get', challenge, origin);
      const data = Buffer.concat([authData, sha(cd)]);
      const signature = kind === 'es256' ? crypto.sign('sha256', data, privateKey) : crypto.sign(null, data, privateKey);
      return { id: b64u(credId), clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(signature) };
    },
  };
}

// The WebAuthn checks themselves are keeperkit's, and tested there.

test('the dashboard: add a passkey, log in with it, remove it', async () => {
  const { db } = freshDb();
  await auth.setPassword(db, 'admin', 'a long enough password');
  let clock = Date.now();
  const { base, close } = await listen(createServer({ db, secureCookies: false, now: () => clock }));
  const post = (p, body, cookie) => fetch(`${base}${p}`, { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  try {
    const login = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base }, body: 'username=admin&password=a+long+enough+password' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const settings = await (await fetch(`${base}/settings`, { headers: { Cookie: cookie } })).text();
    assert.match(settings, /data-passkey-add/);
    const csrf = settings.match(/name="_csrf" value="([^"]+)"/)[1];

    assert.strictEqual((await post('/settings/passkeys/options', { _csrf: 'wrong' }, cookie)).status, 403);
    const create = await (await post('/settings/passkeys/options', { _csrf: csrf }, cookie)).json();
    assert.strictEqual(create.rp.id, '127.0.0.1');
    assert.strictEqual(create.authenticatorSelection.residentKey, 'required');
    const a = authenticator('es256', { rpId: '127.0.0.1' });
    const added = await post('/settings/passkeys', { _csrf: csrf, name: 'Laptop', ...a.create(create.challenge, base) }, cookie);
    assert.strictEqual(added.status, 200, await added.clone().text());
    assert.strictEqual((await added.json()).to, '/settings?saved=passkey');
    const again = await post('/settings/passkeys', { _csrf: csrf, name: 'Laptop', ...a.create(create.challenge, base) }, cookie);
    assert.strictEqual(again.status, 400, 'a challenge is used once');
    assert.match(await (await fetch(`${base}/settings`, { headers: { Cookie: cookie } })).text(), /<td>Laptop<\/td>/);

    // Log in, with no session and no username.
    assert.match(await (await fetch(`${base}/login`)).text(), /data-passkey-login/);
    const get = await (await post('/login/passkey/options', {})).json();
    assert.strictEqual(get.rpId, '127.0.0.1');
    const ok = await post('/login/passkey', a.get(get.challenge, base));
    assert.strictEqual(ok.status, 200);
    const newCookie = ok.headers.get('set-cookie').split(';')[0];
    assert.match(ok.headers.getSetCookie()[1], /^tk_known=/, 'the browser is known for a password login too');
    assert.strictEqual((await fetch(`${base}/`, { headers: { Cookie: newCookie }, redirect: 'manual' })).status, 200);
    assert.strictEqual((await post('/login/passkey', a.get(get.challenge, base))).status, 400, 'no replay');
    const other = authenticator('es256', { rpId: '127.0.0.1' });
    const get2 = await (await post('/login/passkey/options', {})).json();
    assert.strictEqual((await post('/login/passkey', other.get(get2.challenge, base))).status, 401, 'an unknown passkey');
    assert.strictEqual((await fetch(`${base}/login/passkey/options`, { method: 'POST', headers: { Origin: 'https://evil.example' } })).status, 403);

    const id = db.prepare('SELECT id FROM passkeys').get().id;
    const del = await fetch(`${base}/settings/passkeys/${id}/delete`, { method: 'POST', redirect: 'manual',
      headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `_csrf=${encodeURIComponent(csrf)}` });
    assert.strictEqual(del.status, 303);
    clock += 2000;   // the unknown passkey was a wrong try: the next waits a second
    const get3 = await (await post('/login/passkey/options', {})).json();
    assert.strictEqual((await post('/login/passkey', a.get(get3.challenge, base))).status, 401, 'a removed passkey');
  } finally {
    await close();
  }
});

test('many started passkey logins keep nobody out, and a new password can remove the passkeys', async () => {
  const { db } = freshDb();
  const admin = await auth.setPassword(db, 'admin', 'a long enough password');
  const { users } = auth.createAuth(db, { secureCookies: false });
  const origin = 'http://127.0.0.1';
  const a = authenticator();
  users.register(admin.id, a.create(users.registrationOptions(admin.id, { origin }).challenge, origin), { origin, name: 'Laptop' });

  const logIn = (challenge) => users.signIn(a.get(challenge, origin), { origin });
  const mine = users.signInOptions({ origin }).challenge;
  for (let i = 0; i < 5000; i++) users.signInOptions({ origin });
  assert.strictEqual(logIn(mine).id, admin.id, 'the challenge from before the flood still works');

  await auth.setPassword(db, 'admin', 'another long password');
  assert.strictEqual(users.listPasskeys(admin.id).length, 1, 'they stay unless asked');
  assert.strictEqual(logIn(users.signInOptions({ origin }).challenge).id, admin.id);
  await auth.setPassword(db, 'admin', 'a third long password', { removePasskeys: true });
  assert.strictEqual(users.listPasskeys(admin.id).length, 0);
  assert.strictEqual(logIn(users.signInOptions({ origin }).challenge), null, 'a removed passkey');
});
