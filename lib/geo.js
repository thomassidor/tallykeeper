'use strict';
// Country lookup from a local DB-IP Lite country database (CC BY 4.0,
// https://db-ip.com). The lookup happens on this server, nothing is sent
// anywhere, and only the two-letter country code is kept. Without the file,
// country is simply unknown.

const fs = require('node:fs');

async function openGeo(file) {
  if (!file || !fs.existsSync(file)) return { enabled: false, country: () => null };
  const { Reader } = require('maxmind');
  const reader = new Reader(fs.readFileSync(file));
  return {
    enabled: true,
    country(ip) {
      try {
        const r = ip && reader.get(ip.replace(/^::ffff:/, ''));
        const code = r && r.country && r.country.iso_code;
        return typeof code === 'string' && /^[A-Z]{2}$/.test(code) ? code : null;
      } catch {
        return null;
      }
    },
  };
}

// Downloads this month's DB-IP Lite country file, falling back to last month's.
async function fetchGeo(file) {
  const zlib = require('node:zlib');
  const path = require('node:path');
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

module.exports = { openGeo, fetchGeo };
