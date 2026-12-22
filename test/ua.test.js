'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { isBot, buckets } = require('../lib/ua');
const { FIREFOX, IPHONE } = require('./helpers');

test('buckets common browsers', () => {
  assert.deepStrictEqual(buckets(FIREFOX), { browser: 'Firefox', os: 'Linux', device: 'Desktop' });
  assert.deepStrictEqual(buckets(IPHONE), { browser: 'Safari', os: 'iOS', device: 'Mobile' });
  assert.deepStrictEqual(
    buckets('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'),
    { browser: 'Edge', os: 'Windows', device: 'Desktop' });
  assert.deepStrictEqual(
    buckets('Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'),
    { browser: 'Chrome', os: 'Android', device: 'Tablet' });
  assert.deepStrictEqual(
    buckets('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'),
    { browser: 'Chrome', os: 'Android', device: 'Mobile' });
});

test('drops bots and empty user agents', () => {
  assert.ok(isBot(''));
  assert.ok(isBot('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'));
  assert.ok(isBot('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36'));
  assert.ok(isBot('curl/8.5.0 and some padding'));
  assert.ok(!isBot(FIREFOX));
  assert.ok(!isBot(IPHONE));
});

test('drops AI crawlers, automation and anything that is not a browser user agent', () => {
  assert.ok(isBot('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ChatGPT-User/1.0; +https://openai.com/bot'));
  assert.ok(isBot('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 PlaywrightTest'));
  assert.ok(isBot('meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)'));
  assert.ok(isBot('SomeCustomClient/1.0 (made by someone)'));
});

test('people on a CUBOT phone or in Telegram\'s browser are not bots', () => {
  const chrome = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  assert.strictEqual(isBot(`Mozilla/5.0 (Linux; Android 10; CUBOT X30) ${chrome}`), false);
  assert.strictEqual(isBot(`Mozilla/5.0 (Linux; Android 14; K) ${chrome} Telegram-Android/11.4.2 (Samsung SM-S911B; Android 14; SDK 34; HIGH)`), false);
  assert.strictEqual(isBot('TelegramBot (like TwitterBot)'), true);
  assert.strictEqual(isBot('Mozilla/5.0 (compatible; TelegramBot/1.0; +https://telegram.org)'), true);
  assert.strictEqual(isBot('Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)'), true);
});
