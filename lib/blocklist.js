'use strict';
// Referrer spam: sites that send fake visits so their name shows up in
// analytics dashboards. An event whose referrer is one of these hosts, or a
// subdomain of one, is dropped like a bot's.
//
// The list is the well-known offenders. Add to it with TK_REFERRER_BLOCKLIST
// (comma-separated hosts).

const HOSTS = [
  '4webmasters.org', 'adcash.com', 'best-seo-offer.com', 'best-seo-solution.com', 'blackhatworth.com',
  'buttons-for-website.com', 'buttons-for-your-website.com', 'buy-cheap-online.info', 'cenoval.ru', 'darodar.com',
  'econom.co', 'event-tracking.com', 'free-share-buttons.com', 'free-social-buttons.com', 'get-free-traffic-now.com',
  'googlsucks.com', 'hulfingtonpost.com', 'humanorightswatch.org', 'ilovevitaly.com', 'ilovevitaly.ru',
  'kambasoft.com', 'makemoneyonline.com', 'o-o-6-o-o.com', 'o-o-8-o-o.com', 'priceg.com', 'rank-checker.online',
  'ranksonic.info', 'ranksonic.org', 'savetubevideo.com', 'screentoolkit.com', 'semalt.com', 'semaltmedia.com',
  'seo-platform.com', 'simple-share-buttons.com', 'social-buttons.com', 'success-seo.com', 'traffic2money.com',
  'trafficmonetize.com', 'video-chat.in', 'videos-for-your-business.com', 'webmonetizer.net', 'website-analyzer.info',
  'websites-reviews.com', 'xn--80aqafcrtq.cc', 'youporn-forum.ga',
];

function makeBlocklist(extra = []) {
  const set = new Set([...HOSTS, ...extra.map((h) => String(h).trim().toLowerCase()).filter(Boolean)]);
  // True when host or one of its parent domains is listed.
  return function blocked(host) {
    if (!host) return false;
    let h = host;
    for (;;) {
      if (set.has(h)) return true;
      const dot = h.indexOf('.');
      if (dot < 0) return false;
      h = h.slice(dot + 1);
    }
  };
}

const fromEnv = (process.env.TK_REFERRER_BLOCKLIST || '').split(',');
const isSpamReferrer = makeBlocklist(fromEnv);

module.exports = { HOSTS, makeBlocklist, isSpamReferrer };
