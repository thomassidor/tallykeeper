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
  db.prepare("INSERT INTO users (username, password_hash) VALUES ('admin', 'x')").run();
  db.prepare("INSERT INTO sessions (token_hash, user_id, csrf, expires_at) VALUES ('t', 1, 'c', ?)").run(Date.now() + 1e6);
  require('../lib/tokens').createToken(db, 'widget', 'read');
  require('../lib/shares').createShare(db, 1, 'client');
  require('../lib/alerts').configure(db, { url: 'https://webhook.example/secret' });
  return { dir, db };
}

test('a backup has the events but no salt and no logins', () => {
  const { dir, db } = setup();
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM salts').get().n, 1);
  const file = path.join(dir, 'copy.db');
  backup(db, file);
  const copy = new DatabaseSync(file, { readOnly: true });
  const n = (t) => copy.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  assert.deepStrictEqual([n('events'), n('visits'), n('sites'), n('users'), n('salts'), n('sessions'), n('api_tokens'), n('share_links'), n('settings')], [1, 1, 1, 1, 0, 0, 0, 0, 0]);
  copy.close();
  const salt = db.prepare('SELECT salt FROM salts').get().salt;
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
