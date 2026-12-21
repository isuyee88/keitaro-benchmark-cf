-- Flow-cap D1 quota lease table (#1780 DO-RM-3 Slice 4d).
-- Expand-only: replaces per-click Durable Object writes with bounded isolate leases.
CREATE TABLE IF NOT EXISTS flow_cap_leases (
  bucket_key TEXT PRIMARY KEY,
  leased_count INTEGER NOT NULL DEFAULT 0 CHECK (leased_count >= 0),
  cap_limit INTEGER NOT NULL CHECK (cap_limit >= 0),
  window_end_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_flow_cap_leases_window_end
  ON flow_cap_leases (window_end_ms);
