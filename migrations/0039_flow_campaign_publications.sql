-- All Flow snapshot writers share a durable per-Campaign generation and publication lease.
CREATE TABLE flow_campaign_publications (
  campaign_id TEXT PRIMARY KEY NOT NULL,
  generation INTEGER NOT NULL DEFAULT 1,
  published_generation INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  published_at TEXT
);
CREATE INDEX idx_flow_campaign_publications_pending
  ON flow_campaign_publications(updated_at, campaign_id) WHERE generation <> published_generation;

-- Queue in the same D1 transaction, including writes interrupted before their KV publication begins.
INSERT INTO flow_campaign_publications (campaign_id)
  SELECT DISTINCT campaign_id FROM flows WHERE campaign_id IS NOT NULL AND campaign_id <> '';
CREATE TRIGGER flow_publication_insert AFTER INSERT ON flows
WHEN NEW.campaign_id IS NOT NULL AND NEW.campaign_id <> ''
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id) VALUES (NEW.campaign_id)
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER flow_publication_revision AFTER UPDATE OF runtime_revision ON flows
WHEN NEW.campaign_id IS NOT NULL AND NEW.campaign_id <> ''
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id) VALUES (NEW.campaign_id)
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER flow_publication_move AFTER UPDATE OF campaign_id ON flows
WHEN OLD.campaign_id IS NOT NEW.campaign_id AND OLD.campaign_id IS NOT NULL AND OLD.campaign_id <> ''
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id) VALUES (OLD.campaign_id)
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER flow_publication_delete AFTER DELETE ON flows
WHEN OLD.campaign_id IS NOT NULL AND OLD.campaign_id <> ''
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id) VALUES (OLD.campaign_id)
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;

-- Child-only edits must also invalidate a snapshot already being written.
CREATE TRIGGER flow_publication_rows_insert AFTER INSERT ON flow_schema_rows
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM flows WHERE id = NEW.flow_id AND campaign_id IS NOT NULL AND campaign_id <> ''
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER flow_publication_rows_update AFTER UPDATE ON flow_schema_rows
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT DISTINCT campaign_id FROM flows WHERE id IN (OLD.flow_id, NEW.flow_id) AND campaign_id IS NOT NULL AND campaign_id <> ''
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER flow_publication_rows_delete AFTER DELETE ON flow_schema_rows
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM flows WHERE id = OLD.flow_id AND campaign_id IS NOT NULL AND campaign_id <> ''
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER flow_publication_landing_insert AFTER INSERT ON flow_landing_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM flows WHERE id = NEW.flow_id AND campaign_id IS NOT NULL AND campaign_id <> ''
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER flow_publication_landing_update AFTER UPDATE ON flow_landing_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT DISTINCT campaign_id FROM flows WHERE id IN (OLD.flow_id, NEW.flow_id) AND campaign_id IS NOT NULL AND campaign_id <> ''
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER flow_publication_landing_delete AFTER DELETE ON flow_landing_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM flows WHERE id = OLD.flow_id AND campaign_id IS NOT NULL AND campaign_id <> ''
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER flow_publication_offer_insert AFTER INSERT ON flow_offer_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM flows WHERE id = NEW.flow_id AND campaign_id IS NOT NULL AND campaign_id <> ''
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER flow_publication_offer_update AFTER UPDATE ON flow_offer_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT DISTINCT campaign_id FROM flows WHERE id IN (OLD.flow_id, NEW.flow_id) AND campaign_id IS NOT NULL AND campaign_id <> ''
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
CREATE TRIGGER flow_publication_offer_delete AFTER DELETE ON flow_offer_pool
BEGIN
  INSERT INTO flow_campaign_publications (campaign_id)
    SELECT campaign_id FROM flows WHERE id = OLD.flow_id AND campaign_id IS NOT NULL AND campaign_id <> ''
    ON CONFLICT(campaign_id) DO UPDATE SET generation = generation + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
