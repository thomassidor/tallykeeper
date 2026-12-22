'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { FIREFOX } = require('./helpers');

// The serve command as it is run, for settings that bin/tallykeeper reads.

const BIN = path.join(__dirname, '..', 'bin', 'tallykeeper');

async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

async function serve(args, env = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-serve-'));
  const port = await freePort();
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TK_')));
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', BIN, 'serve', '--port', String(port), '--data', data, '--insecure-cookies', ...args],
    { env: { ...clean, TK_SITES: 'example.com', ...env } });
  const exited = new Promise((r) => child.on('exit', r));
  const close = async () => { child.kill(); await exited; fs.rmSync(data, { recursive: true, force: true }); };
  let log = '';
  const listening = new Promise((r) => {
    for (const out of [child.stdout, child.stderr]) out.on('data', (c) => { log += c; if (log.includes('listening on')) r(true); });
  });
  if (!await Promise.race([listening, exited.then(() => false)])) { await close(); throw new Error(`serve stopped at start: ${log}`); }
  return { base: `http://127.0.0.1:${port}`, dbFile: path.join(data, 'tallykeeper.db'), close };
}

// Two requests of each kind that differ only in X-Forwarded-For.
async function twoAddresses(t) {
  const ips = ['203.0.113.5', '203.0.113.6'];
  for (const ip of ips) {
    const hit = await fetch(`${t.base}/_tk/e`, {
      method: 'POST', headers: { 'Content-Type': 'text/plain', 'User-Agent': FIREFOX, 'X-Forwarded-For': ip },
      body: JSON.stringify({ n: 'pageview', u: 'https://example.com/' }),
    });
    assert.strictEqual(hit.status, 202);
  }
  const logins = [];
  for (const ip of ips) { // back to back: the first wrong one holds its address up for a second
    const login = await fetch(`${t.base}/login`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: t.base, 'X-Forwarded-For': ip },
      body: 'username=admin&password=wrong+password+here',
    });
    logins.push(login.status);
  }
  const db = new DatabaseSync(t.dbFile, { readOnly: true });
  const { events, visitors } = db.prepare('SELECT count(*) AS events, count(DISTINCT visitor) AS visitors FROM events').get();
  db.close();
  return { events, visitors, logins };
}

test('--trust-proxy none: serve starts, and ingest and login ignore X-Forwarded-For', async () => {
  for (const [args, env] of [[['--trust-proxy', 'none'], {}], [[], { TK_TRUST_PROXY: 'none' }]]) {
    const t = await serve(args, env);
    try {
      assert.deepStrictEqual(await twoAddresses(t), { events: 2, visitors: 1, logins: [401, 429] });
    } finally { await t.close(); }
  }
});

test('by default, a proxy on the same host is believed', async () => {
  const t = await serve([]);
  try {
    assert.deepStrictEqual(await twoAddresses(t), { events: 2, visitors: 2, logins: [401, 401] });
  } finally { await t.close(); }
});
