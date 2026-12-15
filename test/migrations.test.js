'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { migrate, VERSION } = require('../lib/db');

test('migration 2 backfills visits for events stored by 0.1.0', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'lib', 'schema.sql'), 'utf8'));
  db.exec('PRAGMA user_version = 1');
  db.prepare("INSERT INTO sites (domain, api_key, created_at) VALUES ('example.com', 'tk_x', 0)").run();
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
  assert.strictEqual(db.prepare('PRAGMA user_version').get().user_version, VERSION);
});

test('migration 4 merges /page/ into /page, in events, visits and goals', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const files = ['schema.sql', 'migrations/002-visits.sql', 'migrations/003-visits-table.sql'];
  for (const f of files) db.exec(fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8'));
  db.exec('PRAGMA user_version = 3');
  db.prepare("INSERT INTO sites (domain, api_key, created_at) VALUES ('example.com', 'tk_x', 0)").run();
  for (const [ts, p] of [[0, '/blog/'], [1, '/'], [2, '//']]) {
    db.prepare("INSERT INTO events (site_id, ts, name, path, visitor, session_start) VALUES (1, ?, 'pageview', ?, x'01', ?)").run(ts, p, ts);
    db.prepare("INSERT INTO visits (site_id, visitor, start, last, pageviews, events, entry_path, exit_path) VALUES (1, x'01', ?, ?, 1, 1, ?, ?)").run(ts, ts, p, p);
  }
  for (const m of ['/pricing/', '/pricing', '/docs/', '/blog/*']) db.prepare("INSERT INTO goals (site_id, kind, match) VALUES (1, 'path', ?)").run(m);
  migrate(db);
  assert.deepStrictEqual(db.prepare('SELECT path FROM events ORDER BY ts').all().map((r) => r.path), ['/blog', '/', '/']);
  assert.deepStrictEqual(db.prepare('SELECT entry_path FROM visits ORDER BY start').all().map((r) => r.entry_path), ['/blog', '/', '/']);
  assert.deepStrictEqual(db.prepare('SELECT match FROM goals ORDER BY match').all().map((r) => r.match), ['/blog/*', '/docs', '/pricing']);
});

test('after the rename, the old database file is moved and ek_ keys become tk_', () => {
  const os = require('node:os');
  const { open } = require('../lib/db');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-rename-'));
  const old = new DatabaseSync(path.join(dir, 'eventkeeper.db'));
  old.exec(fs.readFileSync(path.join(__dirname, '..', 'lib', 'schema.sql'), 'utf8'));
  old.exec('PRAGMA user_version = 1');
  old.prepare("INSERT INTO sites (domain, api_key, created_at) VALUES ('example.com', 'ek_secret', 0)").run();
  old.close();
  const db = open(path.join(dir, 'tallykeeper.db'));
  assert.strictEqual(db.prepare('SELECT api_key FROM sites').get().api_key, 'tk_secret');
  assert.ok(!fs.existsSync(path.join(dir, 'eventkeeper.db')));
  db.close();
});

test('migration 6 redacts what was stored before', () => {
  const db = new DatabaseSync(':memory:');
  const files = ['schema.sql', 'migrations/002-visits.sql', 'migrations/003-visits-table.sql', 'migrations/004-trailing-slash.sql', 'migrations/005-tk-keys.sql'];
  for (const f of files) db.exec(fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8'));
  db.exec('PRAGMA user_version = 5');
  db.prepare("INSERT INTO sites (domain, api_key, created_at) VALUES ('example.com', 'tk_x', 0)").run();
  db.prepare(`INSERT INTO events (site_id, ts, name, path, visitor, session_start, utm_source, props)
              VALUES (1, 0, 'pageview', '/u/a@b.dk', x'01', 0, 'a@b.dk', '{"email":"a@b.dk","plan":"pro"}')`).run();
  db.prepare("INSERT INTO visits (site_id, visitor, start, last, pageviews, events, entry_path, exit_path) VALUES (1, x'01', 0, 0, 1, 1, '/u/a@b.dk', '/u/a@b.dk')").run();
  migrate(db);
  assert.deepStrictEqual({ ...db.prepare('SELECT path, utm_source, props FROM events').get() },
    { path: '/u/:email', utm_source: ':email', props: '{"email":":redacted","plan":"pro"}' });
  assert.deepStrictEqual({ ...db.prepare('SELECT entry_path, exit_path FROM visits').get() }, { entry_path: '/u/:email', exit_path: '/u/:email' });
});

test('migration 16 keeps share links and lets a live feed have no site', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const fn of ['tk_redact_path', 'tk_redact_value', 'tk_redact_props']) db.function(fn, (x) => x); // migration 6, on no rows
  const files = ['schema.sql', ...Array.from({ length: 14 }, (_, i) => i + 2).map((n) =>
    fs.readdirSync(path.join(__dirname, '..', 'lib', 'migrations')).find((f) => f.startsWith(String(n).padStart(3, '0'))))
    .map((f) => `migrations/${f}`)];
  for (const f of files) db.exec(fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8'));
  db.exec('PRAGMA user_version = 15');
  db.prepare("INSERT INTO sites (domain, api_key, created_at) VALUES ('example.com', 'tk_x', 0)").run();
  db.prepare("INSERT INTO share_links (site_id, name, token_hash, created_at) VALUES (1, 'client', 'h', 5)").run();
  migrate(db);
  assert.deepStrictEqual({ ...db.prepare('SELECT site_id, kind, name, token_hash, created_at FROM share_links').get() },
    { site_id: 1, kind: 'dashboard', name: 'client', token_hash: 'h', created_at: 5 });
  db.prepare("INSERT INTO share_links (site_id, kind, name, token_hash, created_at) VALUES (NULL, 'live', 'all', 'h2', 6)").run();
  db.prepare("DELETE FROM sites").run();
  assert.deepStrictEqual(db.prepare('SELECT name FROM share_links').all().map((r) => r.name), ['all'], 'a site\'s links go with it');
});
