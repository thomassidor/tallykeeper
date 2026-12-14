-- Per-site path rules: 'exclude' drops events on matching paths, 'mask'
-- stores every matching path as the pattern itself (so /u/* is one page).
CREATE TABLE path_rules (
  id      INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL CHECK (kind IN ('exclude', 'mask')),
  match   TEXT NOT NULL,                    -- a path with * wildcards
  UNIQUE (site_id, kind, match)
);

-- Ingest now replaces what looks like personal data (an email address, a
-- token, a long number) with a placeholder (lib/redact.js). Do the same to
-- what was stored before. tk_redact_* are registered by lib/db.js.
UPDATE events SET path = tk_redact_path(path) WHERE path IS NOT NULL AND path <> tk_redact_path(path);
UPDATE events SET props = tk_redact_props(props) WHERE props IS NOT NULL AND props <> tk_redact_props(props);
UPDATE events SET utm_source = tk_redact_value(utm_source), utm_medium = tk_redact_value(utm_medium),
                  utm_campaign = tk_redact_value(utm_campaign)
WHERE COALESCE(utm_source, utm_medium, utm_campaign) IS NOT NULL;
UPDATE visits SET entry_path = tk_redact_path(entry_path), exit_path = tk_redact_path(exit_path),
                  utm_source = tk_redact_value(utm_source), utm_medium = tk_redact_value(utm_medium),
                  utm_campaign = tk_redact_value(utm_campaign);
