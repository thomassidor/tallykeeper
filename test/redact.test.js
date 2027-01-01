'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { redactPath, redactValue, redactProps, applyPathRules } = require('../lib/redact');
const { ingest } = require('../lib/ingest');
const sites = require('../lib/sites');
const { freshDb, FIREFOX } = require('./helpers');

test('paths lose email addresses, tokens, IDs and long numbers, and keep their shape', () => {
  assert.strictEqual(redactPath('/unsubscribe/jane.doe+news@example.co.uk'), '/unsubscribe/:email');
  assert.strictEqual(redactPath('/reset/9b2f1c4e-7a2d-4c8e-9f3b-2e6d8a1c5b7f'), '/reset/:id');
  assert.strictEqual(redactPath('/files/a3f9c2e81b7d4f60a3f9c2e8'), '/files/:id');
  assert.strictEqual(redactPath('/invite/Xk9pQ2mL7vR4tY8wZ3nB'), '/invite/:token');
  assert.strictEqual(redactPath('/call/+4512345678'), '/call/:number');
  assert.strictEqual(redactPath('/cpr/010190-1234'), '/cpr/:number');
  assert.strictEqual(redactPath('/ssn/123-45-6789'), '/ssn/:number');
  // Ordinary paths are left alone.
  for (const p of ['/', '/blog/my-long-post-about-privacy-in-2024', '/archive/2026-12-14', '/archive/20261214', '/p/12345', '/p/12-345-6789', '/en/pricing']) {
    assert.strictEqual(redactPath(p), p);
  }
});

test('values and props: emails inside text, URLs keep their origin, sensitive keys are dropped', () => {
  assert.strictEqual(redactValue('sent to jane@example.com today'), 'sent to :email today');
  assert.strictEqual(redactValue('https://example.com/u/jane%40example.com?x=1'), 'https://example.com/u/:email');
  assert.strictEqual(redactValue('pro'), 'pro');
  assert.deepStrictEqual(redactProps({ plan: 'pro', email: 'x', Phone: 5, ref: 'Xk9pQ2mL7vR4tY8wZ3nB' }),
    { plan: 'pro', email: ':redacted', Phone: ':redacted', ref: ':token' });
  for (const k of ['ssn', 'cpr', 'national_id', 'passportNumber', 'social_security_number', 'tax_id']) assert.deepStrictEqual(redactProps({ [k]: 'AB1' }), { [k]: ':redacted' });
  assert.deepStrictEqual(redactProps({ nation: 'x', id: 7, personal: true }), { nation: 'x', id: 7, personal: true });
});

test('path rules: exclude wins, a mask stores the pattern', () => {
  const rules = [{ kind: 'exclude', match: '/admin/*' }, { kind: 'mask', match: '/u/*' }];
  assert.deepStrictEqual(applyPathRules('/admin/x', rules), { path: '/admin/x', excluded: true });
  assert.deepStrictEqual(applyPathRules('/u/jane/edit', rules), { path: '/u/*', excluded: false });
  assert.deepStrictEqual(applyPathRules('/about', rules), { path: '/about', excluded: false });
  assert.deepStrictEqual(applyPathRules('/a.b', [{ kind: 'mask', match: '/a.b' }]).path, '/a.b');
  assert.strictEqual(applyPathRules('/axb', [{ kind: 'exclude', match: '/a.b' }]).excluded, false, 'only * is special');
});

test('ingest stores redacted paths, props and UTM tags, and applies the site\'s path rules', () => {
  const { db, sites: [site] } = freshDb();
  sites.addPathRule(db, site.id, 'exclude', '/admin/*');
  sites.addPathRule(db, site.id, 'mask', '/u/*');
  assert.throws(() => sites.addPathRule(db, site.id, 'mask', '/u'), /needs a \*/);
  const ctx = { db, geo: null, ip: '203.0.113.7', ua: FIREFOX, now: Date.UTC(2026, 11, 14, 12) };
  const send = (body) => ingest(JSON.stringify(body), ctx);
  assert.strictEqual(send({ n: 'pageview', u: 'https://example.com/unsubscribe/jane%40example.com?utm_campaign=jane@example.com' }), true);
  assert.strictEqual(send({ n: 'pageview', u: 'https://example.com/admin/users' }), false);
  assert.strictEqual(send({ n: 'pageview', u: 'https://example.com/u/jane' }), true);
  assert.strictEqual(send({ n: '404', u: 'https://example.com/u/bob', p: { path: '/u/bob', email: 'bob@example.com' } }), true);
  const rows = db.prepare('SELECT path, utm_campaign, props FROM events ORDER BY id').all().map((r) => ({ ...r }));
  assert.deepStrictEqual(rows, [
    { path: '/unsubscribe/:email', utm_campaign: ':email', props: null },
    { path: '/u/*', utm_campaign: ':email', props: null }, // the visit keeps its landing UTM tags
    { path: '/u/*', utm_campaign: ':email', props: JSON.stringify({ path: '/u/*', email: ':redacted' }) },
  ]);
});

test('personal data is found inside a segment or value too, and names people write are left alone', () => {
  const cases = {
    '/files/3f2504e0-4f89-11d3-9a0c-0305e82c3301.pdf': '/files/:id.pdf',
    '/reset-3f2504e0-4f89-11d3-9a0c-0305e82c3301': '/reset-:id',
    '/a-9f8e7d6c5b4a3928': '/a-:id',
    '/order-1234567890': '/order-:number',
    '/call/45123456': '/call/:number', // 8 digits, but not a date
    '/login/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U': '/login/:token',
    '/unsub/søren@example.com': '/unsub/:email',
    '/unsub/jane@blåbær.dk': '/unsub/:email',
  };
  for (const [from, to] of Object.entries(cases)) {
    assert.strictEqual(redactPath(from), to);
    assert.strictEqual(redactPath(to), to, 'a second time changes nothing');
  }
  for (const p of ['/post-20261214', '/IMG_20261214_123456.jpg', '/Annual-Report-2024-Final.pdf', '/iPhone-15-Pro-Max-2024-Review', '/Holiday-Photo-1024x768.jpg', '/pkg@1.2.34']) {
    assert.strictEqual(redactPath(p), p);
  }
  assert.strictEqual(redactValue('call +4512345678 now'), 'call :number now');
  assert.deepStrictEqual(redactProps({ ref: 4512345678, day: 20261214, n: 42, ratio: 0.123456789 }), { ref: ':number', day: 20261214, n: 42, ratio: 0.123456789 });
});

test('a value is redacted before it is cut to length, and a bad escape hides nothing', () => {
  const { db } = freshDb();
  const ctx = { db, geo: null, ip: '203.0.113.7', ua: FIREFOX, now: Date.UTC(2026, 11, 14, 12) };
  const long = `${'y'.repeat(85)} jane@example.com`;
  ingest(JSON.stringify({ n: 'x', u: `https://example.com/unsub/jane%40example.com/%ff?utm_source=${encodeURIComponent(long)}`, p: { note: long } }), ctx);
  const row = db.prepare('SELECT path, utm_source, props FROM events').get();
  assert.deepStrictEqual({ ...row }, { path: '/unsub/:email/%ff', utm_source: `${'y'.repeat(85)} :email`, props: JSON.stringify({ note: `${'y'.repeat(85)} :email` }) });
});

test('/admin/* also keeps out /admin/ itself, but not /administration', () => {
  const rules = [{ kind: 'exclude', match: '/admin/*' }];
  assert.strictEqual(applyPathRules('/admin', rules).excluded, true); // how /admin/ is stored
  assert.strictEqual(applyPathRules('/administration', rules).excluded, false);
  assert.strictEqual(applyPathRules('/u', [{ kind: 'mask', match: '/u/*' }]).path, '/u');
});

test('event and property names are redacted too', () => {
  const { db } = freshDb();
  ingest(JSON.stringify({ n: 'Signup jane@example.com', u: 'https://example.com/', p: { 'jane@example.com': 1, email: 'x', plan: 'pro' } }),
    { db, geo: null, ip: '203.0.113.7', ua: FIREFOX, now: Date.UTC(2026, 11, 14, 12) });
  assert.deepStrictEqual({ ...db.prepare('SELECT name, props FROM events').get() }, { name: 'Signup :email', props: '{":email":1,"email":":redacted","plan":"pro"}' });
});
