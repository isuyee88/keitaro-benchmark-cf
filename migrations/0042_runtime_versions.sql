-- Immutable, configuration-level history. No row is created per visitor/click.
CREATE TABLE runtime_landing_versions (
  landing_id TEXT NOT NULL,
  content_hash TEXT NOT NULL CHECK (length(content_hash) = 64 AND content_hash NOT GLOB '*[^0-9a-f]*'),
  html TEXT NOT NULL,
  cta_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (landing_id, content_hash)
);
CREATE TABLE runtime_flow_versions (
  flow_id TEXT NOT NULL,
  flow_version_id TEXT NOT NULL CHECK (length(flow_version_id) = 64 AND flow_version_id NOT GLOB '*[^0-9a-f]*'),
  schema_revision TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (flow_id, flow_version_id)
);

-- All writers, including accidental future SQL, must preserve issued capabilities.
-- INSERT OR REPLACE may bypass delete triggers, so guard conflicting INSERTs too.
CREATE TRIGGER runtime_landing_version_immutable_insert BEFORE INSERT ON runtime_landing_versions
WHEN EXISTS (SELECT 1 FROM runtime_landing_versions WHERE landing_id=NEW.landing_id AND content_hash=NEW.content_hash
  AND (html IS NOT NEW.html OR cta_json IS NOT NEW.cta_json))
BEGIN SELECT RAISE(ABORT, 'Runtime version conflict'); END;
CREATE TRIGGER runtime_flow_version_immutable_insert BEFORE INSERT ON runtime_flow_versions
WHEN EXISTS (SELECT 1 FROM runtime_flow_versions WHERE flow_id=NEW.flow_id AND flow_version_id=NEW.flow_version_id
  AND (schema_revision IS NOT NEW.schema_revision OR payload_json IS NOT NEW.payload_json))
BEGIN SELECT RAISE(ABORT, 'Runtime version conflict'); END;
CREATE TRIGGER runtime_landing_version_immutable_update BEFORE UPDATE ON runtime_landing_versions
BEGIN SELECT RAISE(ABORT, 'immutable runtime version'); END;
CREATE TRIGGER runtime_landing_version_immutable_delete BEFORE DELETE ON runtime_landing_versions
BEGIN SELECT RAISE(ABORT, 'immutable runtime version'); END;
CREATE TRIGGER runtime_flow_version_immutable_update BEFORE UPDATE ON runtime_flow_versions
BEGIN SELECT RAISE(ABORT, 'immutable runtime version'); END;
CREATE TRIGGER runtime_flow_version_immutable_delete BEFORE DELETE ON runtime_flow_versions
BEGIN SELECT RAISE(ABORT, 'immutable runtime version'); END;
