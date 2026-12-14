'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { migrate } = require('../lib/db');

test('migration 2 backfills visits for events stored by 0.1.0', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'lib', 'schema.sql'), 'utf8'));
  db.exec('PRAGMA user_version = 1');
  db.prepare("INSERT INTO sites (domain, api_key, created_at) VALUES ('example.com', 'ek_x', 0)").run();
  const add = (v, ts, ref = null) => db.prepare("INSERT INTO events (site_id, ts, name, path, visitor, referrer) VALUES (1, ?, 'pageview', '/', ?, ?)").run(ts, Buffer.from(v), ref);
  const M = 60e3;
  add('a', 0, 'github.com'); add('a', 10 * M); add('a', 50 * M); // gap of 40 min: two visits
  add('b', 5 * M);
  migrate(db);
  const rows = db.prepare('SELECT ts, session_start FROM events ORDER BY id').all().map((r) => [r.ts, r.session_start]);
  assert.deepStrictEqual(rows, [[0, 0], [10 * M, 0], [50 * M, 50 * M], [5 * M, 5 * M]]);
  const refs = db.prepare('SELECT referrer FROM events ORDER BY id').all().map((r) => r.referrer);
  assert.deepStrictEqual(refs, ['github.com', 'github.com', null, null], 'the landing referrer is copied within its visit only');
  // Migration 3 then builds one visits row per visit.
  const visits = db.prepare('SELECT start, last, pageviews, events, entry_path, exit_path, referrer FROM visits ORDER BY start').all();
  assert.deepStrictEqual(visits.map((v) => [v.start, v.last, v.pageviews, v.events, v.entry_path, v.referrer]),
    [[0, 10 * M, 2, 2, '/', 'github.com'], [5 * M, 5 * M, 1, 1, '/', null], [50 * M, 50 * M, 1, 1, '/', null]]);
  assert.strictEqual(db.prepare('PRAGMA user_version').get().user_version, 3);
});
