-- Share links (0.7.0): a secret link that shows one site's dashboard,
-- read-only, without a login. Only a hash of each link's token is stored;
-- the link is shown once.
CREATE TABLE share_links (
  id           INTEGER PRIMARY KEY,
  site_id      INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX share_links_site ON share_links (site_id);
