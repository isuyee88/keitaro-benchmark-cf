-- 0063_campaign_flows.sql —— shared Flow model (expand-only).
-- A Flow becomes an independent object; Campaigns reference it through campaign_flows.
-- Per-campaign routing fields live on the association, not on the Flow row.
-- flows.campaign_id is kept for rollback/legacy reads and is no longer authoritative.

CREATE TABLE IF NOT EXISTS campaign_flows (
  campaign_id    TEXT NOT NULL,
  flow_id        TEXT NOT NULL,
  weight         INTEGER NOT NULL DEFAULT 100,
  position       INTEGER NOT NULL DEFAULT 0,
  is_default     INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1, 2)),
  state          TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'inactive')),
  collect_clicks INTEGER NOT NULL DEFAULT 1 CHECK (collect_clicks IN (0, 1)),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (campaign_id, flow_id)
);
CREATE INDEX IF NOT EXISTS idx_campaign_flows_flow ON campaign_flows(flow_id);

-- Backfill every legacy campaign-owned Flow once. Idempotent for rolls/releases.
INSERT INTO campaign_flows (campaign_id, flow_id, weight, position, is_default, state, collect_clicks, created_at, updated_at)
SELECT campaign_id, id, weight, position, is_default, state, collect_clicks, created_at, updated_at
FROM flows
WHERE campaign_id IS NOT NULL AND campaign_id <> ''
ON CONFLICT(campaign_id, flow_id) DO NOTHING;

-- Keep the newest Default/Forced per Campaign; demote older duplicates before adding unique indexes.
UPDATE campaign_flows
SET is_default = 0,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE is_default IN (1, 2)
  AND rowid NOT IN (
    SELECT kept.rowid FROM (
      SELECT rowid,
             ROW_NUMBER() OVER (
               PARTITION BY campaign_id, is_default
               ORDER BY updated_at DESC, rowid DESC
             ) AS rank
      FROM campaign_flows
      WHERE is_default IN (1, 2)
    ) AS kept
    WHERE kept.rank = 1
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_campaign_flows_default
  ON campaign_flows(campaign_id) WHERE is_default = 1;
CREATE UNIQUE INDEX IF NOT EXISTS idx_campaign_flows_forced
  ON campaign_flows(campaign_id) WHERE is_default = 2;

-- Association writes invalidate exactly that Campaign's snapshot.
CREATE TRIGGER IF NOT EXISTS campaign_flows_publication_insert AFTER INSERT ON campaign_flows
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id) VALUES (NEW.campaign_id)
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER IF NOT EXISTS campaign_flows_publication_update AFTER UPDATE ON campaign_flows
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT DISTINCT campaign_id FROM (
      SELECT OLD.campaign_id AS campaign_id UNION SELECT NEW.campaign_id AS campaign_id
    )
    WHERE true
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER IF NOT EXISTS campaign_flows_publication_delete AFTER DELETE ON campaign_flows
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id) VALUES (OLD.campaign_id)
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;

-- Flow-level writes must fan out to every referencing Campaign.
CREATE TRIGGER IF NOT EXISTS flow_shared_publication_revision AFTER UPDATE OF runtime_revision ON flows
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM campaign_flows WHERE flow_id = NEW.id
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER IF NOT EXISTS flow_shared_publication_delete AFTER DELETE ON flows
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM campaign_flows WHERE flow_id = OLD.id
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;

-- Child-only edits also fan out to every referencing Campaign.
CREATE TRIGGER IF NOT EXISTS flow_shared_rows_insert AFTER INSERT ON flow_schema_rows
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM campaign_flows WHERE flow_id = NEW.flow_id
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER IF NOT EXISTS flow_shared_rows_update AFTER UPDATE ON flow_schema_rows
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT DISTINCT campaign_id FROM campaign_flows WHERE flow_id IN (OLD.flow_id, NEW.flow_id)
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER IF NOT EXISTS flow_shared_rows_delete AFTER DELETE ON flow_schema_rows
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM campaign_flows WHERE flow_id = OLD.flow_id
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;

CREATE TRIGGER IF NOT EXISTS flow_shared_landing_insert AFTER INSERT ON flow_landing_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM campaign_flows WHERE flow_id = NEW.flow_id
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER IF NOT EXISTS flow_shared_landing_update AFTER UPDATE ON flow_landing_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT DISTINCT campaign_id FROM campaign_flows WHERE flow_id IN (OLD.flow_id, NEW.flow_id)
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER IF NOT EXISTS flow_shared_landing_delete AFTER DELETE ON flow_landing_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM campaign_flows WHERE flow_id = OLD.flow_id
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;

CREATE TRIGGER IF NOT EXISTS flow_shared_offer_insert AFTER INSERT ON flow_offer_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM campaign_flows WHERE flow_id = NEW.flow_id
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER IF NOT EXISTS flow_shared_offer_update AFTER UPDATE ON flow_offer_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT DISTINCT campaign_id FROM campaign_flows WHERE flow_id IN (OLD.flow_id, NEW.flow_id)
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER IF NOT EXISTS flow_shared_offer_delete AFTER DELETE ON flow_offer_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM campaign_flows WHERE flow_id = OLD.flow_id
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;