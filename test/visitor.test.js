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
  const days = db.prepare('SELECT day FROM salt.salts').all().map((r) => r.day);
  assert.deepStrictEqual(days, [dayKey(DAY2)]);
});

test('yesterday\'s salt is gone from the database file and its log, not only from the table', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { open } = require('../lib/db');
  const { runJobs } = require('../lib/retention');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tk-salt-'));
  const file = path.join(dir, 'tallykeeper.db');
  const db = open(file);
  const now = Date.UTC(2026, 11, 13, 10);
  const salt = saltFor(db, now);
  const holds = (which = () => true) => fs.readdirSync(dir).filter(which).some((f) => fs.readFileSync(path.join(dir, f)).includes(salt));
  assert.ok(holds(), 'today\'s is there');
  assert.ok(!holds((f) => !f.startsWith('tallykeeper-salt.db')), 'but not in the database, so not in a copy of it');
  runJobs(db, now + 864e5);
  assert.ok(!holds());
  db.close();
});

test('a salt in the database itself, from before 0.12.0, moves out and the day\'s visitors stay the same', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { open } = require('../lib/db');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tk-salt-'));
  const file = path.join(dir, 'tallykeeper.db');
  const now = Date.UTC(2026, 11, 13, 10);
  let db = open(file);
  const salt = Buffer.alloc(32, 'old salt');
  db.prepare('INSERT INTO main.salts (day, salt) VALUES (?, ?)').run(dayKey(now), salt);
  db.exec('PRAGMA user_version = 17');
  db.close();
  db = open(file);
  assert.deepStrictEqual(saltFor(db, now), salt);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM main.salts').get().n, 0);
  for (const f of ['tallykeeper.db', 'tallykeeper.db-wal']) assert.ok(!fs.readFileSync(path.join(dir, f)).includes(salt), f);
  db.close();
  db = open(file);
  assert.deepStrictEqual(saltFor(db, now), salt, 'and it lasts through a restart');
  db.close();
});
