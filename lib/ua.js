'use strict';
// Turns a user agent into three coarse buckets. The full user agent string is
// never stored: it is too identifying.

const BOT = /bot\b|bot\/|crawl|spider|slurp|headless|phantomjs|lighthouse|pagespeed|preview|monitor|uptime|curl\/|wget\/|python|httpclient|http-client|go-http|okhttp|java\/|libwww|scrapy|axios\/|node-fetch|undici|facebookexternalhit|embedly|whatsapp|telegram|discord|slackbot|vercelbot|feedfetcher|semrush|ahrefs|mj12|dotbot|petalbot|yandex|baiduspider|bytespider|gptbot|claudebot|ccbot|perplexity/i;

function isBot(ua) {
  return !ua || ua.length < 20 || BOT.test(ua);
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
