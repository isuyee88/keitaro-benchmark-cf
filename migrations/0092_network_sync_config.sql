-- Phase 4 (#1613): Affiliate network auto-sync config & offer external_offer_id idempotency.
ALTER TABLE networks ADD COLUMN sync_adapter TEXT NOT NULL DEFAULT 'none';
ALTER TABLE networks ADD COLUMN api_url TEXT;
ALTER TABLE networks ADD COLUMN api_key_encrypted TEXT;
ALTER TABLE networks ADD COLUMN api_key_hint TEXT;
ALTER TABLE networks ADD COLUMN sync_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE networks ADD COLUMN last_sync_at TEXT;
ALTER TABLE networks ADD COLUMN last_sync_status TEXT;
ALTER TABLE networks ADD COLUMN last_sync_log TEXT;

ALTER TABLE offers ADD COLUMN external_offer_id TEXT;
ALTER TABLE offers ADD COLUMN sync_locked_fields TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_offers_network_external
  ON offers(network_id, external_offer_id)
  WHERE external_offer_id IS NOT NULL AND archived_at IS NULL;
