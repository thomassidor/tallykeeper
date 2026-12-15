-- Live feeds (0.9.0): a secret URL that answers the live visitor count as
-- JSON, for one site or (with no site) all of them. They are share links of
-- another kind, so they are made, listed and revoked the same way. SQLite
-- can't drop NOT NULL from site_id, so the table is rebuilt.
CREATE TABLE share_links_new (
  id           INTEGER PRIMARY KEY,
  site_id      INTEGER REFERENCES sites(id) ON DELETE CASCADE,  -- NULL: a live feed of all sites
  kind         TEXT NOT NULL DEFAULT 'dashboard',               -- 'dashboard' or 'live'
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
INSERT INTO share_links_new (id, site_id, name, token_hash, created_at, last_used_at)
  SELECT id, site_id, name, token_hash, created_at, last_used_at FROM share_links;
DROP TABLE share_links;
ALTER TABLE share_links_new RENAME TO share_links;
CREATE INDEX share_links_site ON share_links (site_id);
