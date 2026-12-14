'use strict';
// Country lookup from a local DB-IP Lite country database (CC BY 4.0,
// https://db-ip.com). The lookup happens on this server, nothing is sent
// anywhere, and only the two-letter country code is kept. Without the file,
// country is simply unknown.

const fs = require('node:fs');
const path = require('node:path');

const MAX_AGE = 32 * 864e5; // DB-IP publishes a new file every month

function mtime(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return -1; }
}

// The newest of the given files that exists, or null.
function newest(files) {
  return files.filter((f) => f && mtime(f) >= 0).sort((a, b) => mtime(b) - mtime(a))[0] || null;
}

// files: one path or a list (the image's copy and a fresher download); the
// newest is used. reload() picks again, so a download takes effect at once.
async function openGeo(files) {
  const list = [].concat(files);
  let reader = null;
  const geo = {
    enabled: false,
    file: null,
    reload() {
      const file = newest(list);
      if (!file) return geo;
      const { Reader } = require('maxmind');
      reader = new Reader(fs.readFileSync(file));
      geo.enabled = true;
      geo.file = file;
      return geo;
    },
    country(ip) {
      if (!reader) return null;
      try {
        const r = ip && reader.get(ip.replace(/^::ffff:/, ''));
        const code = r && r.country && r.country.iso_code;
        return typeof code === 'string' && /^[A-Z]{2}$/.test(code) ? code : null;
      } catch {
        return null;
      }
    },
  };
  return geo.reload();
}

// Downloads this month's DB-IP Lite country file, falling back to last month's.
async function fetchGeo(file) {
  const zlib = require('node:zlib');
  const now = new Date();
  const months = [0, 1].map((back) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    return d.toISOString().slice(0, 7);
  });
  for (const month of months) {
    const url = `https://download.db-ip.com/free/dbip-country-lite-${month}.mmdb.gz`;
    const res = await fetch(url);
    if (!res.ok) continue;
    const data = zlib.gunzipSync(Buffer.from(await res.arrayBuffer()));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, data);
    fs.renameSync(`${file}.tmp`, file);
    return { month, bytes: data.length };
  }
  throw new Error('could not download the DB-IP Lite country database');
}

// Keeps the country file fresh: once a day, if the newest file is more than a
// month old, downloads a new one to `file` and reloads. The download is a
// plain GET of a public file and carries nothing about visitors.
function autoUpdate(geo, file, { files = [file], everyMs = 864e5, now = () => Date.now(), fetch = fetchGeo, log = console } = {}) {
  let running = false;
  async function check() {
    if (running) return;
    const current = newest(files);
    if (current && now() - mtime(current) < MAX_AGE) return;
    running = true;
    try {
      const r = await fetch(file);
      geo.reload();
      log.log(`Updated the country database to DB-IP Lite ${r.month}.`);
    } catch (err) {
      log.error(`country database update failed: ${err.message}`);
    } finally {
      running = false;
    }
  }
  const first = check();
  const t = setInterval(check, everyMs);
  t.unref();
  return { first, stop: () => clearInterval(t) };
}

module.exports = { openGeo, fetchGeo, autoUpdate, newest, MAX_AGE };
