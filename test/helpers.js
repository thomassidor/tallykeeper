'use strict';
const { open } = require('../lib/db');
const { addSite } = require('../lib/sites');

const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

function freshDb(domains = ['example.com']) {
  const db = open(':memory:');
  const sites = domains.map((d) => addSite(db, d, 0));
  return { db, sites };
}

module.exports = { freshDb, FIREFOX, IPHONE };
