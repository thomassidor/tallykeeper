'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { saltFor, rotate, visitorHash, dayKey } = require('../lib/visitor');
const { freshDb } = require('./helpers');

const DAY1 = Date.UTC(2026, 11, 13, 10);
const DAY2 = Date.UTC(2026, 11, 14, 10);

test('the same visitor hashes the same within a day', () => {
  const { db } = freshDb();
  const a = visitorHash(saltFor(db, DAY1), 1, '203.0.113.5', 'UA');
  const b = visitorHash(saltFor(db, DAY1 + 3600e3), 1, '203.0.113.5', 'UA');
  assert.deepStrictEqual(a, b);
  assert.strictEqual(a.length, 16);
});

test('hashes differ across days, sites, IPs and user agents', () => {
  const { db } = freshDb();
  const base = visitorHash(saltFor(db, DAY1), 1, '203.0.113.5', 'UA').toString('hex');
  assert.notStrictEqual(visitorHash(saltFor(db, DAY2), 1, '203.0.113.5', 'UA').toString('hex'), base);
  assert.notStrictEqual(visitorHash(saltFor(db, DAY1), 2, '203.0.113.5', 'UA').toString('hex'), base);
  assert.notStrictEqual(visitorHash(saltFor(db, DAY1), 1, '203.0.113.6', 'UA').toString('hex'), base);
  assert.notStrictEqual(visitorHash(saltFor(db, DAY1), 1, '203.0.113.5', 'UA2').toString('hex'), base);
});

test('rotate keeps only today\'s salt', () => {
  const { db } = freshDb();
  saltFor(db, DAY1);
  assert.strictEqual(rotate(db, DAY2), 1);
  const days = db.prepare('SELECT day FROM salts').all().map((r) => r.day);
  assert.deepStrictEqual(days, [dayKey(DAY2)]);
});
