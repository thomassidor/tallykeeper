-- Settings made in the dashboard (0.8.0), as keys and values. The alert
-- webhook lives here (alert_webhook, alert_format, alert_base_url), with when
-- an alert last went out or failed. Backups leave the alert keys out.
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
