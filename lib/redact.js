'use strict';
// Keeps personal data out of what a page sends by mistake. The tracker already
// drops query strings, but a path can still hold an email address or a token
// (/unsubscribe/jane@example.com, /reset/9f8e…), and a site can attach one to
// an event's properties. Anything that looks like that is replaced by a
// placeholder on the server, before it is stored:
//
//   :email   an email address
//   :id      a UUID, or a long hexadecimal string
//   :token   a long random-looking string of letters and digits
//   :number  a run of 8 or more digits (a phone, account or personal number)
//
// They are found anywhere in a path segment or value (/files/<uuid>.pdf is
// stored as /files/:id.pdf), and in the names of events and properties.
//
// Property values whose key names personal data (email, phone, …) are
// replaced by :redacted whatever they hold.

// Lengths are bounded, so a very long value can't make the search slow.
const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,8}(?:xn--[\p{L}\p{N}-]{2,59}|\p{L}{2,63})/gu;
const UUID = /(?<![0-9a-f])[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}(?![0-9a-f])/gi;
const JWT = /(?<![A-Za-z0-9])eyJ[\w-]{5,}\.[\w-]{5,}(?:\.[\w-]*)?/g;
const WORD = /\+?[A-Za-z0-9_-]+/g;
const HEX = /^(?:0x)?[0-9a-f]{16,}$/i;
// Also personal numbers written in parts: 010190-1234 (Denmark, Sweden) and 123-45-6789 (US).
const NUMBER = /^\+?\d{8,}$|^\d{6}-\d{4}$|^\d{3}-\d{2}-\d{4}$/;
const DIGITS = /\d{8,}/g;
const DATE = /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/; // 20261214 is a date, not personal
const TOKEN_CHARS = /^[A-Za-z0-9_-]{20,}$/;

const SENSITIVE_KEY = /^(e-?mail(_?address)?|phone(_?number)?|tel(ephone)?|mobile|(first|last|full|given|family|user)_?name|surname|address|street|zip(_?code)?|post_?code|ip(_?address)?|password|passwd|ssn|social_?security(_?(number|no))?|national_?id(_?(number|no))?|personal_?(id|number)|personnummer|cpr|nino|bsn|tax_?id|passport(_?(number|no))?|birth_?(day|date)|dob)$/i;

// A part of a name that people write: Report, iPhone, v2, 2024, 1080p, 800x600.
const PLAIN = /^(?:[A-Z]*[a-z]*(?:[A-Z][a-z]+)*\d{0,7}|\d{1,4}[A-Za-z]{0,3}|\d+x\d+)$/;

// A random token mixes letters and digits in one long run, or has upper case,
// lower case and digits throughout. A slug like 'my-post-about-2024' or a file
// name like 'Annual-Report-2024-Final' is neither.
function looksLikeToken(s) {
  if (!TOKEN_CHARS.test(s) || !/\d/.test(s) || !/[A-Za-z]/.test(s)) return false;
  if (s.split(/[-_]/).every((part) => PLAIN.test(part))) return false;
  if (/[a-z]/.test(s) && /[A-Z]/.test(s) && (s.match(/\d/g) || []).length >= 3) return true;
  return s.split(/[-_]/).some((part) => part.length >= 16 && /\d/.test(part) && /[A-Za-z]/.test(part));
}

const number = (s) => (DATE.test(s) ? s : ':number');

// One word (letters, digits, - and _) to its placeholder, or itself with the
// long numbers in it replaced.
function redactWord(s) {
  if (HEX.test(s) && /\d/.test(s)) return ':id';
  if (NUMBER.test(s)) return number(s);
  if (looksLikeToken(s)) return ':token';
  return s.split(/([-_])/).map((part) => (HEX.test(part) && /\d/.test(part) ? ':id' : part.replace(DIGITS, number))).join('');
}

// Any text: a path segment, a whole value, or a name.
function redactText(s) {
  return s.replace(EMAIL, ':email').replace(UUID, ':id').replace(JWT, ':token').replace(WORD, redactWord);
}

function redactPath(p) {
  if (typeof p !== 'string') return p;
  return p.split('/').map(redactText).join('/');
}

// Percent-escapes to characters. One bad escape doesn't keep the others (an
// email address with %40 in it) from being read.
function decodePath(s) {
  const all = (x) => { try { return decodeURIComponent(x); } catch { return null; } };
  return all(s) ?? s.replace(/(?:%[0-9a-f]{2})+/gi, (run) => all(run) ?? run.replace(/%[0-7][0-9a-f]/gi, all));
}

// A string property or UTM value. URLs and paths keep their shape, without
// any query string or fragment.
function redactValue(v) {
  if (Number.isInteger(v)) return redactText(String(v)) === String(v) ? v : ':number';
  if (typeof v !== 'string') return v;
  if (/^https?:\/\//i.test(v)) {
    try {
      const u = new URL(v);
      return u.origin + redactPath(decodePath(u.pathname));
    } catch { /* not a URL after all */ }
  }
  if (v.startsWith('/')) return redactPath(v.split(/[?#]/)[0]);
  return redactText(v);
}

function redactProps(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[redactText(k)] = SENSITIVE_KEY.test(k) ? ':redacted' : redactValue(v);
  return out;
}

// '/blog/*' matches like SQLite's GLOB after queries.pathGlob(): '*' is any
// run of characters, '/' included, and nothing else is special.
function globRegExp(pattern) {
  return new RegExp(`^${pattern.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
}

// A site's path rules (see sites.addPathRule) applied to a stored path:
// null when the path isn't tracked, the rule's pattern when the paths it
// matches count as one page, else the path itself. Paths are stored without
// their trailing slash, so /admin/* also keeps out /admin/, stored as /admin.
function applyPathRules(path, rules) {
  if (path == null || !rules || !rules.length) return { path, excluded: false };
  for (const r of rules) {
    const re = globRegExp(r.match);
    if (!re.test(path) && !(r.kind === 'exclude' && re.test(`${path}/`))) continue;
    if (r.kind === 'exclude') return { path, excluded: true };
    return { path: r.match, excluded: false };
  }
  return { path, excluded: false };
}

module.exports = { decodePath, redactText, redactPath, redactValue, redactProps, globRegExp, applyPathRules };
