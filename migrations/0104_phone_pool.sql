-- #1955 Phase 3: Pay-Per-Call CSR async DNI phone number lease pool (expand-only).
-- Hot click/LP paths never synchronously touch this table; CSR calls POST /api/dni/lease asynchronously.
CREATE TABLE IF NOT EXISTS phone_pool (
  phone_number TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  is_fallback INTEGER NOT NULL DEFAULT 0,
  assigned_click_id TEXT,
  lease_expires_at INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_phone_pool_lease
  ON phone_pool (campaign_id, is_fallback, lease_expires_at, last_used_at);
