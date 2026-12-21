-- Sign-in on keeperkit (0.10.0): its users, sessions, passkeys and tokens tables.
-- Users keep their ids and password hashes (the username becomes the login name,
-- and everyone is an admin); passkeys keep working, with the user handle they
-- were made with; API tokens, share links and live feeds keep their hashes, so
-- they all go on working. Sessions don't carry over: everyone signs in once more.
-- The old tables are copied aside first, because with foreign keys on, dropping
-- users would delete its passkeys.
CREATE TABLE tk_old_users AS SELECT * FROM users;
CREATE TABLE tk_old_passkeys AS SELECT * FROM passkeys;
DROP TABLE sessions;
DROP TABLE passkeys;
DROP TABLE users;

CREATE TABLE users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, note TEXT, login TEXT,
  password_hash TEXT, code_lookup TEXT, code_hash TEXT, session_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, created_by TEXT, disabled_at TEXT, last_seen_at TEXT,
  setup_lookup TEXT, setup_hash TEXT, setup_expires_at TEXT);
INSERT INTO users (id, name, role, login, password_hash, created_at)
  SELECT id, username, 'admin', lower(trim(username)), password_hash, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM tk_old_users;

CREATE TABLE passkeys (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), cred_id TEXT NOT NULL UNIQUE,
  public_key BLOB NOT NULL, alg INTEGER NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_used_at INTEGER, user_handle TEXT);
INSERT INTO passkeys (id, user_id, cred_id, public_key, alg, sign_count, name, created_at, last_used_at, user_handle)
  SELECT id, user_id, cred_id, public_key, alg, sign_count, name, created_at, last_used_at, tk_b64u('tk-user-' || user_id) FROM tk_old_passkeys;
DROP TABLE tk_old_passkeys;
DROP TABLE tk_old_users;

CREATE TABLE sessions (
  id TEXT PRIMARY KEY, subject TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, csrf TEXT NOT NULL,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT, user_agent TEXT);
CREATE INDEX sessions_subject ON sessions (subject);
CREATE INDEX sessions_expires ON sessions (expires_at);

CREATE TABLE tokens (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, scope TEXT, subject TEXT, token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL, created_by TEXT, expires_at TEXT, max_uses INTEGER, use_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT, revoked_at TEXT);
INSERT INTO tokens (kind, name, scope, token_hash, created_at, last_used_at)
  SELECT 'api', name, scope, token_hash, tk_iso(created_at), tk_iso(last_used_at) FROM api_tokens ORDER BY id;
INSERT INTO tokens (kind, name, subject, token_hash, created_at, last_used_at)
  SELECT CASE kind WHEN 'live' THEN 'live' ELSE 'share' END, name, CAST(site_id AS TEXT), token_hash, tk_iso(created_at), tk_iso(last_used_at)
  FROM share_links ORDER BY id;
DROP TABLE api_tokens;
DROP TABLE share_links;
