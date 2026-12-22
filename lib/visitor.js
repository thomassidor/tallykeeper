'use strict';
// Counting unique visitors without cookies or personal data.
//
// visitor = sha256(today's salt, site, IP, user agent), cut to 16 bytes.
// The salt is random, made fresh every UTC day, and the old one is deleted,
// so a hash can't be recomputed or linked across days by anyone, including
// whoever runs tallykeeper. The IP and user agent are only held in memory
// while the hash is made; they are never stored or logged.

const crypto = require('node:crypto');

function dayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

// Today's salt, created on first use. It is kept in a file of its own
// (attachSalts in lib/db.js).
function saltFor(db, ts) {
  const day = dayKey(ts);
  const row = db.prepare('SELECT salt FROM salt.salts WHERE day = ?').get(day);
  if (row) return Buffer.from(row.salt);
  db.prepare('INSERT OR IGNORE INTO salt.salts (day, salt) VALUES (?, ?)').run(day, crypto.randomBytes(32));
  return Buffer.from(db.prepare('SELECT salt FROM salt.salts WHERE day = ?').get(day).salt);
}

// Deletes every salt but today's (and makes today's). Returns how many went.
function rotate(db, ts) {
  saltFor(db, ts);
  return Number(db.prepare('DELETE FROM salt.salts WHERE day < ?').run(dayKey(ts)).changes);
}

function visitorHash(salt, siteId, ip, ua) {
  return crypto.createHash('sha256')
    .update(salt)
    .update(`\0${siteId}\0${ip || ''}\0${ua || ''}`)
    .digest()
    .subarray(0, 16);
}

module.exports = { dayKey, saltFor, rotate, visitorHash };
