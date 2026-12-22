'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { open } = require('../lib/db');
const { ingest } = require('../lib/ingest');
const { addSite } = require('../lib/sites');

const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

function freshDb(domains = ['example.com']) {
  const db = open(':memory:');
  const sites = domains.map((d) => addSite(db, d, 0));
  return { db, sites };
}

// A database as version `v` of the schema left it, for testing the migrations after it.
const LIB = path.join(__dirname, '..', 'lib');
const SCHEMA = ['schema.sql', ...fs.readdirSync(path.join(LIB, 'migrations')).sort().map((f) => `migrations/${f}`)];
function dbAt(v, file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  for (const fn of ['tk_redact_path', 'tk_redact_value', 'tk_redact_props']) db.function(fn, (x) => x); // for migration 6, on no rows
  for (const f of SCHEMA.slice(0, v)) db.exec(fs.readFileSync(path.join(LIB, f), 'utf8'));
  db.exec(`PRAGMA user_version = ${v}`);
  return db;
}

// One event on a site, each from a visitor of its own.
let visitors = 0;
function visit(db, domain, { ts, r, path: page = '/', n = 'pageview', p } = {}) {
  visitors++;
  const ip = `10.${(visitors >> 16) & 255}.${(visitors >> 8) & 255}.${visitors & 255}`;
  return ingest(JSON.stringify({ n, u: `https://${domain}${page}`, r, p }), { db, geo: null, ip, ua: FIREFOX, now: ts });
}

// Starts a server on a free port.
async function listen(server) {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { port, base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { freshDb, dbAt, visit, listen, FIREFOX, IPHONE };
