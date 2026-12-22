'use strict';
// The dashboard's time zone: TK_TZ or --tz when set, else the one chosen in the
// dashboard, else Europe/Copenhagen.

const { isValidTz } = require('./time');

const DEFAULT = 'Europe/Copenhagen';
const KEY = 'tz';

function stored(db) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY);
  return row && isValidTz(row.value) ? row.value : null;
}

const zoneOf = (db, fixed) => fixed || stored(db) || DEFAULT;

function setZone(db, tz) {
  tz = String(tz || '').trim();
  if (!tz || !isValidTz(tz)) throw new Error(`unknown time zone: ${tz}`);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEY, tz);
}

const zones = () => ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC')];

module.exports = { zoneOf, stored, setZone, zones };
