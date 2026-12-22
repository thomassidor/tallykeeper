-- Personal data sent by mistake is now replaced anywhere in a path segment or
-- value (lib/redact.js), not only when it is all of it, and in the names of
-- events and properties. Do the same to what was stored before. The rollups are made from the events, so they are cleared and
-- built again.
UPDATE events SET name = tk_redact_text(name) WHERE name <> tk_redact_text(name);
UPDATE events SET path = tk_redact_path(path) WHERE path IS NOT NULL AND path <> tk_redact_path(path);
UPDATE events SET props = tk_redact_props(props) WHERE props IS NOT NULL AND props <> tk_redact_props(props);
UPDATE events SET utm_source = tk_redact_value(utm_source), utm_medium = tk_redact_value(utm_medium),
                  utm_campaign = tk_redact_value(utm_campaign)
WHERE COALESCE(utm_source, utm_medium, utm_campaign) IS NOT NULL;
UPDATE visits SET entry_path = tk_redact_path(entry_path), exit_path = tk_redact_path(exit_path),
                  utm_source = tk_redact_value(utm_source), utm_medium = tk_redact_value(utm_medium),
                  utm_campaign = tk_redact_value(utm_campaign);
DELETE FROM rollup_lists;
DELETE FROM rollup_totals;
DELETE FROM rollup_days;
