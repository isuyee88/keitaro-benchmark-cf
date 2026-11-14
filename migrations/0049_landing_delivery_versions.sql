-- Landing delivery configuration and immutable configuration-level history.
-- Existing local delivery and runtime_landing_versions retain their v1 semantics.
ALTER TABLE landings ADD COLUMN url TEXT;
ALTER TABLE landings ADD COLUMN redirect_type TEXT NOT NULL DEFAULT '302';

CREATE TABLE runtime_landing_delivery_versions (
  landing_id TEXT NOT NULL,
  delivery_version_id TEXT NOT NULL CHECK (length(delivery_version_id) = 64 AND delivery_version_id NOT GLOB '*[^0-9a-f]*'),
  payload_json TEXT NOT NULL,
  html TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (landing_id, delivery_version_id)
);

-- INSERT OR REPLACE must not silently rewrite an already-issued capability.
CREATE TRIGGER runtime_landing_delivery_version_immutable_insert BEFORE INSERT ON runtime_landing_delivery_versions
WHEN EXISTS (SELECT 1 FROM runtime_landing_delivery_versions
  WHERE landing_id=NEW.landing_id AND delivery_version_id=NEW.delivery_version_id
    AND (payload_json IS NOT NEW.payload_json OR html IS NOT NEW.html))
BEGIN SELECT RAISE(ABORT, 'Runtime delivery version conflict'); END;
CREATE TRIGGER runtime_landing_delivery_version_immutable_update BEFORE UPDATE ON runtime_landing_delivery_versions
BEGIN SELECT RAISE(ABORT, 'immutable runtime delivery version'); END;
CREATE TRIGGER runtime_landing_delivery_version_immutable_delete BEFORE DELETE ON runtime_landing_delivery_versions
BEGIN SELECT RAISE(ABORT, 'immutable runtime delivery version'); END;
