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
  const stop = async () => { child.kill(); await exited; };
  const close = async () => { await stop(); fs.rmSync(data, { recursive: true, force: true }); };
  let log = '';
  const listening = new Promise((r) => {
    for (const out of [child.stdout, child.stderr]) out.on('data', (c) => { log += c; if (log.includes('listening on')) r(true); });
  });
  if (!await Promise.race([listening, exited.then(() => false)])) { await close(); throw new Error(`serve stopped at start: ${log}`); }
  return { base: `http://127.0.0.1:${port}`, port, data, log: () => log, dbFile: path.join(data, 'tallykeeper.db'), stop, close };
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

// Runs a command to its end, with `input` piped to it: { code, out }.
function run(args, env = {}, input = '') {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TK_')));
  const child = spawn(BIN, args, { env: { ...clean, ...env } }); // as a person runs it: the file is executable
  child.stdin.on('error', () => {}).end(input); // it may end without reading it
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (c) => { out += c; });
  return new Promise((r) => child.on('close', (code) => r({ code, out })));
}

test('serve says how to log in the first time, and what is wrong in plain words', async () => {
  const t = await serve([]);
  try {
    assert.match(t.log(), /listening on/);
    const until = Date.now() + 2000;
    while (!/setup code/.test(t.log()) && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    assert.match(t.log(), new RegExp(`Open http://localhost:${t.port}/login`));
    assert.match(t.log(), /Enter the setup code \S+/);
    const data = path.join(t.data, 'other');
    const wrong = await Promise.all([
      run(['serve', '--port', String(t.port), '--data', data]),
      run(['serve', '--data', data], { TK_TZ: 'Paris' }),
      run(['serve', '--data', path.join(t.dbFile, 'x')]),
      run(['--version']),
    ]);
    assert.deepStrictEqual(wrong.map((w) => w.code), [1, 1, 1, 0]);
    assert.match(wrong[0].out, /port \d+ is already in use/);
    assert.match(wrong[1].out, /unknown time zone: Paris\. Use a name like/);
    assert.match(wrong[2].out, /can't write to the data directory/);
    for (const w of wrong) assert.doesNotMatch(w.out, /\n\s+at /, 'no stack trace');
  } finally { await t.close(); }
});

test('restore puts a copy back, and refuses while the server runs', async () => {
  const t = await serve([]);
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tk-copy-')), 'copy.db');
  let open = true;
  try {
    const env = { TK_DATA: t.data };
    const hit = () => fetch(`${t.base}/_tk/e`, { method: 'POST', headers: { 'User-Agent': FIREFOX }, body: JSON.stringify({ n: 'pageview', u: 'https://example.com/' }) });
    await hit();
    assert.strictEqual((await run(['backup', copy], env)).code, 0);
    await hit();
    const busy = await run(['restore', copy], env);
    assert.strictEqual(busy.code, 1);
    assert.match(busy.out, /server is running: stop it first/);
    assert.strictEqual((await hit()).status, 202, 'the server goes on');
    await t.stop(); open = false;
    const done = await run(['restore', copy], env);
    assert.strictEqual(done.code, 0, done.out);
    assert.match(done.out, /Restored 1 site\(s\) and 1 event\(s\)/);
    const kept = new DatabaseSync(path.join(t.data, 'backups', 'before-restore.db'), { readOnly: true });
    assert.strictEqual(kept.prepare('SELECT COUNT(*) AS n FROM events').get().n, 3, 'what was there before is kept');
    kept.close();
    fs.writeFileSync(copy, 'not a database');
    assert.match((await run(['restore', copy], env)).out, /is not a tallykeeper backup/);
    fs.writeFileSync(t.dbFile, 'damaged');
    fs.copyFileSync(path.join(t.data, 'backups', 'before-restore.db'), copy);
    assert.match((await run(['restore', copy], env)).out, /Restored 1 site\(s\) and 3 event\(s\)[^]*\.damaged/);
  } finally {
    if (open) await t.stop();
    fs.rmSync(t.data, { recursive: true, force: true });
    fs.rmSync(path.dirname(copy), { recursive: true, force: true });
  }
});

test('admin set-password says which passkeys still log in, and removes them when asked', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-password-'));
  const set = (...more) => run(['admin', 'set-password', ...more], { TK_DATA: data }, 'a long enough password\n');
  const query = (sql) => { const db = new DatabaseSync(path.join(data, 'tallykeeper.db')); try { return db.prepare(sql).all(); } finally { db.close(); } };
  try {
    assert.deepStrictEqual(await set(), { code: 0, out: 'Password set for admin.\n' });
    query("INSERT INTO passkeys (user_id, cred_id, public_key, alg, name, created_at) SELECT id, 'abc', 'key', -7, 'Laptop', '2026-01-01T00:00:00.000Z' FROM users");
    const kept = await set();
    assert.strictEqual(kept.code, 0, kept.out);
    assert.match(kept.out, /1 passkey still logs in\..*--remove-passkeys/);
    const removed = await set('--remove-passkeys');
    assert.deepStrictEqual(removed, { code: 0, out: 'Password set for admin. No passkey logs in any more.\n' });
    assert.strictEqual(query('SELECT id FROM passkeys').length, 0);
  } finally { fs.rmSync(data, { recursive: true, force: true }); }
});
