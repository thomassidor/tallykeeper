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
  // Ordinary paths are left alone.
  for (const p of ['/', '/blog/my-long-post-about-privacy-in-2024', '/archive/2026-12-14', '/archive/20261214', '/p/12345', '/en/pricing']) {
    assert.strictEqual(redactPath(p), p);
  }
});

test('values and props: emails inside text, URLs keep their origin, sensitive keys are dropped', () => {
  assert.strictEqual(redactValue('sent to jane@example.com today'), 'sent to :email today');
  assert.strictEqual(redactValue('https://example.com/u/jane%40example.com?x=1'), 'https://example.com/u/:email');
  assert.strictEqual(redactValue('pro'), 'pro');
  assert.deepStrictEqual(redactProps({ plan: 'pro', email: 'x', Phone: 5, ref: 'Xk9pQ2mL7vR4tY8wZ3nB' }),
    { plan: 'pro', email: ':redacted', Phone: ':redacted', ref: ':token' });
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
