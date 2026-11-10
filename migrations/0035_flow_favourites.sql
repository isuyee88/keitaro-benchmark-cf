-- #173: shared display metadata, independent of traffic/schema revisions.
ALTER TABLE flows ADD COLUMN is_favourite INTEGER NOT NULL DEFAULT 0
  CHECK (is_favourite IN (0, 1));
CREATE INDEX idx_flows_favourite ON flows(is_favourite, campaign_id) WHERE archived_at IS NULL;
