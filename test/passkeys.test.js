'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { createServer } = require('../lib/server');
const auth = require('../lib/auth');
const webauthn = require('../lib/webauthn');
const { freshDb } = require('./helpers');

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

test('registration and login verify, for ES256 and EdDSA', () => {
  for (const kind of ['es256', 'ed25519']) {
    const a = authenticator(kind, { rpId: 'stats.example' });
    const opts = { challenge: 'c1', origin: 'https://stats.example', rpId: 'stats.example' };
    const reg = webauthn.verifyRegistration(a.create('c1', opts.origin), opts);
    assert.strictEqual(reg.credId, a.id);
    assert.strictEqual(reg.alg, kind === 'es256' ? -7 : -8);
    const stored = { public_key: reg.publicKey, alg: reg.alg, sign_count: 0 };
    const opts2 = { ...opts, challenge: 'c2' };
    assert.strictEqual(webauthn.verifyAssertion(a.get('c2', opts.origin), stored, opts2), 0);

    assert.throws(() => webauthn.verifyAssertion(a.get('c2', 'https://evil.example'), stored, opts2), /wrong origin/);
    assert.throws(() => webauthn.verifyAssertion(a.get('other', opts.origin), stored, opts2), /challenge/);
    assert.throws(() => webauthn.verifyAssertion(a.get('c2', opts.origin, { flags: 0x01 }), stored, opts2), /verify the user/);
    assert.throws(() => webauthn.verifyAssertion(a.get('c2', opts.origin), stored, { ...opts2, rpId: 'other.example' }), /another site/);
    const forged = { ...a.get('c2', opts.origin), signature: b64u(crypto.randomBytes(70)) };
    assert.throws(() => webauthn.verifyAssertion(forged, stored, opts2));
    assert.throws(() => webauthn.verifyRegistration(a.create('c1', opts.origin), { ...opts, challenge: 'c9' }), /challenge/);
  }
});

test('a sign counter that goes back is refused', () => {
  const a = authenticator('es256', { rpId: 'x.test', counter: 5 });
  const o = { challenge: 'c', origin: 'https://x.test', rpId: 'x.test' };
  const reg = webauthn.verifyRegistration(a.create('c', o.origin), o);
  const stored = { public_key: reg.publicKey, alg: reg.alg, sign_count: 5 };
  assert.strictEqual(webauthn.verifyAssertion(a.get('c', o.origin), stored, o), 6);
  assert.throws(() => webauthn.verifyAssertion(a.get('c', o.origin, { step: -2 }), { ...stored, sign_count: 6 }, o), /counter/);
});

test('CBOR: bad input throws instead of reading past the end', () => {
  assert.throws(() => webauthn.cbor(Buffer.from([0x5a, 0xff, 0xff, 0xff, 0xff])), /ends early/);
  assert.throws(() => webauthn.cbor(Buffer.from([0x9f])), /indefinite/);
  assert.deepStrictEqual(webauthn.cbor(enc(new Map([[1, 'a'], [-2, Buffer.from([1])]])))[0], new Map([[1, 'a'], [-2, Buffer.from([1])]]));
});

test('the dashboard: add a passkey, log in with it, remove it', async () => {
  const { db } = freshDb();
  auth.setPassword(db, 'admin', 'a long enough password');
  const server = createServer({ db, secureCookies: false });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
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
    const get3 = await (await post('/login/passkey/options', {})).json();
    assert.strictEqual((await post('/login/passkey', a.get(get3.challenge, base))).status, 401);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
