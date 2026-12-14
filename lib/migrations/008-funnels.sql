-- Funnels (0.6.0): ordered steps (page paths with * wildcards, or custom
-- event names) that a visitor takes within one visit. Worked out from the
-- events when the dashboard is shown; nothing new is stored about visitors.
CREATE TABLE funnels (
  id      INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name    TEXT NOT NULL,
  steps   TEXT NOT NULL                     -- JSON: [{ "kind": "path" | "event", "match": "..." }]
);
