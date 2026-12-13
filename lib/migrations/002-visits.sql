-- Visits: an event belongs to its visitor's current visit when that visitor
-- had an event in the last 30 minutes. session_start is the visit's first
-- event time, so (site_id, visitor, session_start) names a visit. Nothing new
-- is learned: the daily visitor hash already links a day's events.
ALTER TABLE events ADD COLUMN session_start INTEGER;
CREATE INDEX events_site_visitor_ts ON events (site_id, visitor, ts);

-- Backfill events stored before this migration.
WITH marked AS (
  SELECT id, site_id, visitor, ts,
         CASE WHEN LAG(ts) OVER w IS NULL OR ts - LAG(ts) OVER w > 1800000 THEN ts END AS start
  FROM events
  WINDOW w AS (PARTITION BY site_id, visitor ORDER BY ts, id)
), visits AS (
  SELECT id, MAX(start) OVER (PARTITION BY site_id, visitor ORDER BY ts, id ROWS UNBOUNDED PRECEDING) AS session_start
  FROM marked
)
UPDATE events SET session_start = visits.session_start FROM visits WHERE events.id = visits.id;

-- 0.1.0 stored the referrer and UTM tags only on a visit's landing event.
-- Copy them to the visit's other events, as ingest now does.
WITH landing AS MATERIALIZED (
  SELECT site_id, visitor, session_start, referrer, utm_source, utm_medium, utm_campaign
  FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY site_id, visitor, session_start ORDER BY ts, id) AS rn FROM events)
  WHERE rn = 1
)
UPDATE events SET referrer = landing.referrer, utm_source = landing.utm_source,
                  utm_medium = landing.utm_medium, utm_campaign = landing.utm_campaign
FROM landing
WHERE events.site_id = landing.site_id AND events.visitor = landing.visitor AND events.session_start = landing.session_start;
