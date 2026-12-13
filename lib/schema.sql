-- eventkeeper schema. Read PRIVACY.md before adding a column: nothing that
-- identifies a person (IP address, full user agent, full URL with query
-- string, full referrer URL, cookies, device IDs) is ever stored.

CREATE TABLE sites (
  id             INTEGER PRIMARY KEY,
  domain         TEXT NOT NULL UNIQUE,
  api_key        TEXT NOT NULL UNIQUE,      -- for the server-to-server/app API
  retention_days INTEGER NOT NULL DEFAULT 730,
  created_at     INTEGER NOT NULL
);

-- One random salt per UTC day. Only today's is ever kept: once it is gone,
-- yesterday's visitor hashes can't be linked to anything, not even by us.
CREATE TABLE salts (
  day  TEXT PRIMARY KEY,                    -- YYYY-MM-DD (UTC)
  salt BLOB NOT NULL
);

CREATE TABLE events (
  id            INTEGER PRIMARY KEY,
  site_id       INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  ts            INTEGER NOT NULL,           -- ms since epoch
  name          TEXT NOT NULL,              -- 'pageview' or a custom event name
  path          TEXT,                       -- pathname only, never the query string
  referrer      TEXT,                       -- referring host only
  utm_source    TEXT,
  utm_medium    TEXT,
  utm_campaign  TEXT,
  browser       TEXT,                       -- bucket, e.g. 'Firefox'
  os            TEXT,                       -- bucket, e.g. 'Android'
  device        TEXT,                       -- 'Desktop' | 'Mobile' | 'Tablet'
  country       TEXT,                       -- ISO 3166-1 alpha-2
  visitor       BLOB NOT NULL,              -- daily salted hash, see lib/visitor.js
  props         TEXT                        -- small JSON object, see lib/ingest.js
);
CREATE INDEX events_site_ts ON events (site_id, ts);
CREATE INDEX events_site_name_ts ON events (site_id, name, ts);

CREATE TABLE goals (
  id      INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL CHECK (kind IN ('event', 'path')),
  match   TEXT NOT NULL,                    -- event name, or path with * wildcards
  UNIQUE (site_id, kind, match)
);

CREATE TABLE users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL
);

-- Dashboard logins. The cookie holds a random token; only its hash is stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
