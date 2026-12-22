'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { open } = require('../lib/db');
const { addSite } = require('../lib/sites');
const { ingest } = require('../lib/ingest');
const { backup, daily } = require('../lib/backup');
const { FIREFOX } = require('./helpers');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-backup-'));
  const db = open(path.join(dir, 'tallykeeper.db'));
  addSite(db, 'example.com', 0);
  ingest(JSON.stringify({ n: 'pageview', u: 'https://example.com/' }), { db, geo: null, ip: '10.0.0.1', ua: FIREFOX, now: Date.now() });
  db.prepare("INSERT INTO users (name, role, login, password_hash, created_at) VALUES ('admin', 'admin', 'admin', 'x', '2026-01-01')").run();
  db.prepare("INSERT INTO sessions (id, subject, version, csrf, created_at, expires_at) VALUES ('t', 'u1', 1, 'c', '2026-01-01', '2999-01-01')").run();
  require('../lib/auth').createAuth(db);   // makes the setup codes' secret
  require('../lib/tokens').createToken(db, 'widget', 'read');
  require('../lib/shares').createShare(db, 1, 'client');
  require('../lib/alerts').configure(db, { url: 'https://webhook.example/secret' });
  return { dir, db };
}

test('a backup has the events but no salt and no logins', () => {
  const { dir, db } = setup();
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM salt.salts').get().n, 1);
  const file = path.join(dir, 'copy.db');
  backup(db, file);
  const copy = new DatabaseSync(file, { readOnly: true });
  const n = (t) => copy.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  assert.deepStrictEqual([n('events'), n('visits'), n('sites'), n('users') + n('passkeys'), n('salts'), n('sessions'), n('tokens'), n('settings')], [1, 1, 1, 0, 0, 0, 0, 0]);
  copy.close();
  const salt = db.prepare('SELECT salt FROM salt.salts').get().salt;
  assert.ok(!fs.readFileSync(file).includes(Buffer.from(salt)), 'the salt bytes are not left in free pages');
});

test('daily copies: one per day, the newest few kept', () => {
  const { dir, db } = setup();
  const b = path.join(dir, 'backups');
  fs.mkdirSync(b);
  const day = 864e5;
  const t0 = Date.UTC(2026, 11, 1, 12);
  for (let i = 0; i < 5; i++) daily(db, b, 3, t0 + i * day);
  assert.strictEqual(daily(db, b, 3, t0 + 4 * day), null, 'already made today');
  assert.deepStrictEqual(fs.readdirSync(b).sort(), ['tallykeeper-2026-12-03.db', 'tallykeeper-2026-12-04.db', 'tallykeeper-2026-12-05.db']);
});

test('a copy that was cut short is cleared away at the next one', () => {
  const { dir, db } = setup();
  const b = path.join(dir, 'backups');
  fs.mkdirSync(b);
  fs.writeFileSync(path.join(b, 'tallykeeper-2026-11-30.db.tmp'), 'half a copy, with its salt');
  fs.writeFileSync(path.join(b, 'notes.tmp'), 'not ours');
  daily(db, b, 3, Date.UTC(2026, 11, 1, 12));
  assert.deepStrictEqual(fs.readdirSync(b).sort(), ['notes.tmp', 'tallykeeper-2026-12-01.db']);
});
