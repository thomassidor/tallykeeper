'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { makeBlocklist, isSpamReferrer } = require('../lib/blocklist');
const { ingest } = require('../lib/ingest');
const { freshDb, FIREFOX } = require('./helpers');

test('known spam referrers and their subdomains are blocked, others are not', () => {
  assert.ok(isSpamReferrer('semalt.com'));
  assert.ok(isSpamReferrer('www.semalt.com'));
  assert.ok(!isSpamReferrer('notsemalt.com'));
  assert.ok(!isSpamReferrer('github.com'));
  assert.ok(!isSpamReferrer(null));
  const custom = makeBlocklist([' Spam.Example ']);
  assert.ok(custom('a.spam.example'));
});

test('an event from a spam referrer is dropped silently', () => {
  const { db } = freshDb();
  const ctx = { db, geo: null, ip: '203.0.113.7', ua: FIREFOX, now: Date.UTC(2026, 11, 14, 12) };
  assert.strictEqual(ingest(JSON.stringify({ n: 'pageview', u: 'https://example.com/', r: 'https://darodar.com/x' }), ctx), false);
  assert.strictEqual(ingest(JSON.stringify({ n: 'pageview', u: 'https://example.com/', r: 'https://github.com/x' }), ctx), true);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 1);
});
