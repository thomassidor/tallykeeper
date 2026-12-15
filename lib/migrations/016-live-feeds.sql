-- Live feeds (0.9.0): a secret URL that answers one site's live visitor count
-- as JSON. They are share links of another kind, so they are made, listed and
-- revoked the same way.
ALTER TABLE share_links ADD COLUMN kind TEXT NOT NULL DEFAULT 'dashboard';
