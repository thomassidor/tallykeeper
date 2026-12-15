-- Passkeys (0.7.0): WebAuthn credentials for the dashboard login, next to the
-- password. Only public keys are stored; the private key never leaves the
-- person's device or password manager.
CREATE TABLE passkeys (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cred_id      TEXT NOT NULL UNIQUE,  -- base64url
  public_key   BLOB NOT NULL,         -- SPKI DER
  alg          INTEGER NOT NULL,      -- COSE: -7 ES256, -8 EdDSA, -257 RS256
  sign_count   INTEGER NOT NULL DEFAULT 0,
  name         TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
