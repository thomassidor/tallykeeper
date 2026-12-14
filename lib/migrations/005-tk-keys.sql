-- The project was renamed (eventkeeper to tallykeeper) and site keys now
-- start with tk_. Existing keys keep their secret part.
UPDATE sites SET api_key = 'tk_' || substr(api_key, 4) WHERE api_key LIKE 'ek\_%' ESCAPE '\';
