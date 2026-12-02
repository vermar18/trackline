ALTER TABLE items ADD COLUMN completed_at CHAR(24) NULL;

-- Recover the latest recorded Done transition; use last update for legacy records
-- that have no transition history, so they are not archived prematurely.
UPDATE items SET completed_at = COALESCE(
  (SELECT MAX(events.at) FROM events WHERE events.item_id=items.id
    AND events.kind='Updated' AND events.body LIKE '%Status: % → Done%'),
  updated
) WHERE status='Done';
