-- One row per visit, kept up to date by ingest, so the dashboard reads visits
-- instead of grouping events every time. It holds nothing the events don't:
-- the counts, first and last page of each visit, and the visit-wide fields
-- (where it came from, country and the browser buckets), which are the same
-- on every event of a visit because the visitor hash covers IP and user agent.
CREATE TABLE visits (
  id           INTEGER PRIMARY KEY,
  site_id      INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  visitor      BLOB NOT NULL,               -- the daily hash, as on events
  start        INTEGER NOT NULL,            -- first event, ms since epoch (events.session_start)
  last         INTEGER NOT NULL,            -- latest event
  pageviews    INTEGER NOT NULL,
  events       INTEGER NOT NULL,            -- all events, page views included
  entry_path   TEXT,                        -- first page viewed
  exit_path    TEXT,                        -- latest page viewed
  referrer     TEXT,
  utm_source   TEXT,
  utm_medium   TEXT,
  utm_campaign TEXT,
  browser      TEXT,
  os           TEXT,
  device       TEXT,
  country      TEXT
);
CREATE UNIQUE INDEX visits_key ON visits (site_id, visitor, start);
CREATE INDEX visits_site_start ON visits (site_id, start);

INSERT INTO visits (site_id, visitor, start, last, pageviews, events, entry_path, exit_path,
                    referrer, utm_source, utm_medium, utm_campaign, browser, os, device, country)
SELECT e.site_id, e.visitor, e.session_start, MAX(e.ts), SUM(e.name = 'pageview'), COUNT(*),
       (SELECT path FROM events f WHERE f.site_id = e.site_id AND f.visitor = e.visitor AND f.session_start = e.session_start
          AND f.name = 'pageview' ORDER BY f.ts, f.id LIMIT 1),
       (SELECT path FROM events f WHERE f.site_id = e.site_id AND f.visitor = e.visitor AND f.session_start = e.session_start
          AND f.name = 'pageview' ORDER BY f.ts DESC, f.id DESC LIMIT 1),
       MAX(e.referrer), MAX(e.utm_source), MAX(e.utm_medium), MAX(e.utm_campaign),
       MAX(e.browser), MAX(e.os), MAX(e.device), MAX(e.country)
FROM events e
WHERE e.session_start IS NOT NULL
GROUP BY e.site_id, e.visitor, e.session_start;
