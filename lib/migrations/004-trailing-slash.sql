-- '/blog/' and '/blog' are one page: paths are stored without a trailing
-- slash (except '/'), as ingest now does. Goals on paths follow.
UPDATE events SET path = CASE WHEN rtrim(path, '/') = '' THEN '/' ELSE rtrim(path, '/') END
WHERE path LIKE '%/' AND path <> '/';
UPDATE visits SET entry_path = CASE WHEN rtrim(entry_path, '/') = '' THEN '/' ELSE rtrim(entry_path, '/') END
WHERE entry_path LIKE '%/' AND entry_path <> '/';
UPDATE visits SET exit_path = CASE WHEN rtrim(exit_path, '/') = '' THEN '/' ELSE rtrim(exit_path, '/') END
WHERE exit_path LIKE '%/' AND exit_path <> '/';
UPDATE OR IGNORE goals SET match = CASE WHEN rtrim(match, '/') = '' THEN '/' ELSE rtrim(match, '/') END
WHERE kind = 'path' AND match LIKE '%/' AND match <> '/';
DELETE FROM goals WHERE kind = 'path' AND match LIKE '%/' AND match <> '/'; -- duplicates of a goal that already existed
