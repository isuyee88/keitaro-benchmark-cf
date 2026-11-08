CREATE TABLE IF NOT EXISTS postback_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversion_id TEXT NOT NULL,
  target_index INTEGER NOT NULL CHECK (target_index >= 0),
  method TEXT NOT NULL CHECK (method IN ('GET', 'POST')),
  url TEXT NOT NULL,
  body TEXT,
  entity_type TEXT CHECK (entity_type IN ('campaign_id', 'source_id', 'network_id')),
  entity_id TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'in_flight', 'delivered', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  lease_token TEXT,
  lease_expires_at TEXT,
  last_status INTEGER,
  last_error TEXT,
  delivered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (conversion_id, target_index)
);

ALTER TABLE conversions
  ADD COLUMN outbound_version INTEGER NOT NULL DEFAULT 0 CHECK (outbound_version >= 0);

CREATE INDEX IF NOT EXISTS idx_postback_outbox_due
  ON postback_outbox(state, available_at, lease_expires_at, id);

UPDATE app_meta
SET value = '1.30.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'schema_version';
