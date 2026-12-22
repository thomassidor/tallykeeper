'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createServer } = require('../lib/server');
const { createClient } = require('../sdk/tallykeeper-client');
const { freshDb } = require('./helpers');

test('the SDK sends events with its key and default props, and never throws', async () => {
  const { db, sites } = freshDb();
  const server = createServer({ db, secureCookies: false });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const endpoint = `http://127.0.0.1:${server.address().port}/`;
  try {
    const tk = createClient({ endpoint, siteKey: sites[0].api_key, props: { app_version: '1.6.0' } });
    assert.strictEqual(await tk.track('Device added', { driver: 'calendar' }, { path: '/devices?id=7' }), true);
    await tk.flush();
    const row = db.prepare('SELECT name, path, props FROM events').get();
    assert.deepStrictEqual({ ...row }, { name: 'Device added', path: '/devices', props: '{"app_version":"1.6.0","driver":"calendar"}' });

    const errors = [];
    const bad = createClient({ endpoint, siteKey: 'tk_wrong', onError: (e) => errors.push(e.message) });
    assert.strictEqual(await bad.track('x'), false);
    assert.match(errors[0], /401/);

    const circular = {};
    circular.self = circular;
    const odd = createClient({ endpoint, siteKey: sites[0].api_key, onError: (e) => errors.push(e.name) });
    assert.strictEqual(await odd.track('x', { circular }), false);
    assert.strictEqual(await odd.track('x', { big: 1n }, null), false);
    assert.deepStrictEqual(errors.slice(1), ['TypeError', 'TypeError'], 'told, not thrown');

    const down = createClient({ endpoint: 'http://127.0.0.1:1', siteKey: 'tk_x' });
    assert.strictEqual(await down.track('x'), false);

    const off = createClient({ endpoint, siteKey: sites[0].api_key, enabled: false });
    assert.strictEqual(await off.track('x'), false);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 1);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
