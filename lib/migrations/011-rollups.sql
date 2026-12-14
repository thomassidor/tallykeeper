-- Daily rollups (0.6.0), see lib/rollup.js: per site and UTC day, the
-- dashboard's totals and lists, so long periods read a row per day instead of
-- every visit. Counts only; built for days that are over.
CREATE TABLE rollup_days (
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day     INTEGER NOT NULL,                 -- UTC midnight, ms since epoch
  PRIMARY KEY (site_id, day)
);
CREATE TABLE rollup_totals (
  site_id        INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day            INTEGER NOT NULL,
  visitors       INTEGER NOT NULL,
  visits         INTEGER NOT NULL,
  pageviews      INTEGER NOT NULL,
  events         INTEGER NOT NULL,          -- custom events
  bounces        INTEGER NOT NULL,
  duration       INTEGER NOT NULL,          -- sum over visits, ms
  engaged        INTEGER NOT NULL,          -- sum over visits, ms
  engaged_visits INTEGER NOT NULL,          -- visits that reported engagement
  PRIMARY KEY (site_id, day)
);
CREATE TABLE rollup_lists (
  site_id   INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  day       INTEGER NOT NULL,
  list      TEXT NOT NULL,                  -- path, entry, exit, referrer, utm_*, country, browser, os, device
  value     TEXT,
  visitors  INTEGER NOT NULL,
  visits    INTEGER,
  count     INTEGER,                        -- page views
  engaged   INTEGER,                        -- path only: sum and count of reports
  engaged_n INTEGER,
  scroll    INTEGER,
  scroll_n  INTEGER
);
CREATE INDEX rollup_lists_key ON rollup_lists (site_id, list, day);
