-- Alerts (0.7.0), see lib/alerts.js: what has been sent to the webhook, so
-- each finding is sent once. A key names a site and a finding, such as
-- "example.com spike 2026-12-13"; keys older than 30 days are deleted.
CREATE TABLE alerts_sent (
  key TEXT PRIMARY KEY,
  ts INTEGER NOT NULL
);
