'use strict';
// Keeps personal data out of what a page sends by mistake. The tracker already
// drops query strings, but a path can still hold an email address or a token
// (/unsubscribe/jane@example.com, /reset/9f8e…), and a site can attach one to
// an event's properties. Anything that looks like that is replaced by a
// placeholder on the server, before it is stored:
//
//   :email   an email address, anywhere in a path segment or value
//   :id      a UUID, or a long hexadecimal string
//   :token   a long random-looking string of letters and digits
//   :number  a run of 8 or more digits (a phone, account or personal number)
//
// Property values whose key names personal data (email, phone, …) are
// replaced by :redacted whatever they hold.

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const HEX = /^(?:0x)?[0-9a-f]{16,}$/i;
const NUMBER = /^\+?\d{8,}$|^\d{6}-\d{4}$/; // also a Danish CPR number
const DATE = /^\d{4}-?\d{2}-?\d{2}$/; // 2026-12-14 or 20261214 is a date, not personal
const TOKEN_CHARS = /^[A-Za-z0-9_-]{20,}$/;

const SENSITIVE_KEY = /^(e-?mail(_?address)?|phone(_?number)?|tel(ephone)?|mobile|(first|last|full|given|family|user)_?name|surname|address|street|zip(_?code)?|post_?code|ip(_?address)?|password|passwd|ssn|cpr|birth_?(day|date)|dob)$/i;

// A random token mixes letters and digits in one long run, or has upper case,
// lower case and digits throughout. A slug like 'my-post-about-2024' is neither.
function looksLikeToken(s) {
  if (!TOKEN_CHARS.test(s) || !/\d/.test(s) || !/[A-Za-z]/.test(s)) return false;
  if (/[a-z]/.test(s) && /[A-Z]/.test(s) && (s.match(/\d/g) || []).length >= 3) return true;
  return s.split(/[-_]/).some((part) => part.length >= 16 && /\d/.test(part) && /[A-Za-z]/.test(part));
}

// One word (a path segment, or a whole value) to its placeholder, or itself.
function redactWord(s) {
  if (UUID.test(s) || (HEX.test(s) && /\d/.test(s))) return ':id';
  if (NUMBER.test(s) && !DATE.test(s)) return ':number';
  if (looksLikeToken(s)) return ':token';
  return s;
}

function redactPath(p) {
  if (typeof p !== 'string') return p;
  return p.split('/').map((seg) => redactWord(seg.replace(EMAIL, ':email'))).join('/');
}

// A string property or UTM value. URLs and paths keep their shape, without
// any query string or fragment.
function redactValue(v) {
  if (typeof v !== 'string') return v;
  if (/^https?:\/\//i.test(v)) {
    try {
      const u = new URL(v);
      let path = u.pathname;
      try { path = decodeURIComponent(path); } catch { /* keep it encoded */ }
      return u.origin + redactPath(path);
    } catch { /* not a URL after all */ }
  }
  if (v.startsWith('/')) return redactPath(v.split(/[?#]/)[0]);
  const s = v.replace(EMAIL, ':email');
  const word = redactWord(s.trim());
  return word === s.trim() ? s : word;
}

function redactProps(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = SENSITIVE_KEY.test(k) ? ':redacted' : redactValue(v);
  return out;
}

// '/blog/*' matches like SQLite's GLOB after queries.pathGlob(): '*' is any
// run of characters, '/' included, and nothing else is special.
function globRegExp(pattern) {
  return new RegExp(`^${pattern.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
}

// A site's path rules (see sites.addPathRule) applied to a stored path:
// null when the path isn't tracked, the rule's pattern when the paths it
// matches count as one page, else the path itself.
function applyPathRules(path, rules) {
  if (path == null || !rules || !rules.length) return { path, excluded: false };
  for (const r of rules) {
    if (!globRegExp(r.match).test(path)) continue;
    if (r.kind === 'exclude') return { path, excluded: true };
    return { path: r.match, excluded: false };
  }
  return { path, excluded: false };
}

module.exports = { redactPath, redactValue, redactProps, redactWord, looksLikeToken, globRegExp, applyPathRules, SENSITIVE_KEY };
