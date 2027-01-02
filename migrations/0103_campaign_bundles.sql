-- #1947 Phase 1: Single-row compiled campaign config bundle for D1 Global Read Replication + Cache API.
-- Expand-only: additive table only; zero impact on existing tables or live KV reads.
CREATE TABLE IF NOT EXISTS campaign_bundles (
  campaign_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  bundle_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
