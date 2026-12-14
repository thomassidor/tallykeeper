-- Engagement (0.6.0): the tracker reports, per page view, how long the page
-- was shown and in use and how far down it was scrolled. Both are added to
-- the page view's row; the visit keeps the sum of its pages' time. NULL means
-- nothing was reported (older events, or a page left at once).
ALTER TABLE events ADD COLUMN engaged INTEGER;  -- ms
ALTER TABLE events ADD COLUMN scroll INTEGER;   -- 0-100, in steps of 10
ALTER TABLE visits ADD COLUMN engaged INTEGER;  -- ms, the sum over its page views
