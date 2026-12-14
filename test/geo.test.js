'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { autoUpdate, newest, openGeo, MAX_AGE } = require('../lib/geo');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tk-geo-'));
}

function touch(file, ageMs) {
  fs.writeFileSync(file, 'x');
  const t = (Date.now() - ageMs) / 1000;
  fs.utimesSync(file, t, t);
}

const quiet = { log() {}, error() {} };

test('the newest existing file wins', () => {
  const d = tmp();
  const a = path.join(d, 'a.mmdb');
  const b = path.join(d, 'b.mmdb');
  touch(a, 10 * 864e5);
  touch(b, 864e5);
  assert.strictEqual(newest([a, b, path.join(d, 'missing.mmdb')]), b);
  assert.strictEqual(newest([path.join(d, 'missing.mmdb')]), null);
});

test('without a file, country lookup is off', async () => {
  const geo = await openGeo([path.join(tmp(), 'none.mmdb')]);
  assert.strictEqual(geo.enabled, false);
  assert.strictEqual(geo.country('1.2.3.4'), null);
});

test('a file older than a month is replaced and reloaded; a fresh one is left alone', async () => {
  const d = tmp();
  const baked = path.join(d, 'baked.mmdb');
  const fresh = path.join(d, 'fresh.mmdb');
  let fetched = 0;
  let reloaded = 0;
  const geo = { reload() { reloaded++; } };
  const fetch = async (file) => { fetched++; touch(file, 0); return { month: '2026-12' }; };

  touch(baked, MAX_AGE + 864e5);
  const u1 = autoUpdate(geo, fresh, { files: [baked, fresh], fetch, log: quiet });
  await u1.first;
  u1.stop();
  assert.deepStrictEqual([fetched, reloaded], [1, 1]);

  const u2 = autoUpdate(geo, fresh, { files: [baked, fresh], fetch, log: quiet });
  await u2.first;
  u2.stop();
  assert.deepStrictEqual([fetched, reloaded], [1, 1], 'the new download is fresh, so nothing happens');
});

test('a failed download is logged and keeps the old file', async () => {
  const d = tmp();
  const errors = [];
  const u = autoUpdate({ reload() { throw new Error('should not reload'); } }, path.join(d, 'g.mmdb'), {
    fetch: async () => { throw new Error('offline'); },
    log: { log() {}, error: (m) => errors.push(m) },
  });
  await u.first;
  u.stop();
  assert.match(errors[0], /offline/);
});
