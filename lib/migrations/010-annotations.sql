-- Annotations (0.6.0): short notes on a site's chart ("Deployed v1.2",
-- "Posted on HN"), added in the dashboard or by a deploy script.
CREATE TABLE annotations (
  id         INTEGER PRIMARY KEY,
  site_id    INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  ts         INTEGER NOT NULL,              -- when it happened, ms since epoch
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX annotations_site_ts ON annotations (site_id, ts);
