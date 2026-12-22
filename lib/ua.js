'use strict';
// Turns a user agent into three coarse buckets. The full user agent string is
// never stored: it is too identifying.

// (Not CUBOT, which makes phones, nor Telegram's in-app browser.)
const BOT = new RegExp([
  '(?<!cu)bot\\b', '(?<!cu)bot/', 'crawl', 'spider', 'slurp', 'headless', 'phantomjs', 'puppeteer', 'playwright', 'selenium',
  'lighthouse', 'pagespeed', 'preview', 'monitor', 'uptime', 'screenshot',
  'curl/', 'wget/', 'python', 'httpclient', 'http-client', 'go-http', 'go-resty', 'okhttp', 'java/', 'libwww', 'scrapy',
  'axios/', 'node-fetch', 'undici', 'httpx', 'postmanruntime', 'insomnia', 'wordpress/', 'cfnetwork',
  'facebookexternalhit', 'meta-external', 'embedly', 'whatsapp', 'telegrambot', 'discord', 'slackbot', 'vercelbot', 'feedfetcher',
  'semrush', 'ahrefs', 'mj12', 'dotbot', 'petalbot', 'yandex', 'baiduspider', 'bytespider', 'seznam', 'qwantify', 'dataprovider',
  'gptbot', 'chatgpt-user', 'oai-searchbot', 'claudebot', 'claude-web', 'ccbot', 'perplexity', 'youbot', 'diffbot', 'amazonbot',
  'applebot', 'googleother', 'google-extended', 'google-inspectiontool', 'mediapartners', 'adsbot', 'ia_archiver', 'archive\\.org',
  'zgrab', 'masscan', 'nmap', 'censys', 'expanse',
].join('|'), 'i');

// Every browser in use sends a user agent that starts with "Mozilla/5.0 ";
// scripts and tools mostly don't.
function isBot(ua) {
  return !ua || ua.length < 20 || !ua.startsWith('Mozilla/5.0 ') || BOT.test(ua);
}

function browser(ua) {
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet';
  if (/Vivaldi\//.test(ua)) return 'Vivaldi';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS\/|Chromium\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua) && /Version\//.test(ua)) return 'Safari';
  if (/AppleWebKit\//.test(ua) && /Mobile\//.test(ua)) return 'Safari'; // in-app iOS web views
  return 'Other';
}

function os(ua) {
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Mac OS X|Macintosh/.test(ua)) return 'macOS';
  if (/Linux|X11/.test(ua)) return 'Linux';
  return 'Other';
}

function device(ua) {
  if (/iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'Tablet';
  if (/Mobi|iPhone|iPod/.test(ua)) return 'Mobile';
  return 'Desktop';
}

function buckets(ua) {
  ua = ua || '';
  return { browser: browser(ua), os: os(ua), device: device(ua) };
}

module.exports = { isBot, buckets };
