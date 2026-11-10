-- Original click context is stored in a separate DO, never one D1 write per click.
-- These tables only contain keys that have an accepted conversion.
CREATE TABLE IF NOT EXISTS conversion_click_context (
  campaign_id TEXT NOT NULL,
  click_id TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  captured_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  resolved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  payload_hash TEXT NOT NULL,
  network_json TEXT NOT NULL CHECK(json_valid(network_json)),
  client_json TEXT NOT NULL CHECK(json_valid(client_json)),
  dimensions_json TEXT NOT NULL CHECK(json_valid(dimensions_json)),
  sub_ids_json TEXT NOT NULL CHECK(json_valid(sub_ids_json)),
  raw_cf_status TEXT NOT NULL,
  PRIMARY KEY(campaign_id,click_id)
);
CREATE TABLE IF NOT EXISTS conversion_context_jobs (
  campaign_id TEXT NOT NULL,
  click_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','captured','not_linked','expired','unavailable')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  state_updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deadline TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now','+7 days')),
  lease_token TEXT,
  lease_until TEXT,
  last_error TEXT,
  PRIMARY KEY(campaign_id,click_id)
);
CREATE INDEX IF NOT EXISTS idx_conversion_context_due ON conversion_context_jobs(state,available_at);
CREATE INDEX IF NOT EXISTS idx_conversion_context_asn ON conversion_click_context(json_extract(network_json,'$.asn'),campaign_id,click_id);
CREATE INDEX IF NOT EXISTS idx_conversion_context_country ON conversion_click_context(json_extract(network_json,'$.country'),campaign_id,click_id);
CREATE INDEX IF NOT EXISTS idx_conversion_context_sub1 ON conversion_click_context(json_extract(sub_ids_json,'$[0]'),campaign_id,click_id);
