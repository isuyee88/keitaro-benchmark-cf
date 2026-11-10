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
  schema_revision TEXT NOT NULL,
  content_hash TEXT NOT NULL CHECK (length(content_hash) = 64 AND content_hash NOT GLOB '*[^0-9a-f]*'),
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (flow_id, schema_revision)
);

-- All writers, including accidental future SQL, must preserve issued capabilities.
CREATE TRIGGER runtime_landing_version_immutable_update BEFORE UPDATE ON runtime_landing_versions
BEGIN SELECT RAISE(ABORT, 'immutable runtime version'); END;
CREATE TRIGGER runtime_landing_version_immutable_delete BEFORE DELETE ON runtime_landing_versions
BEGIN SELECT RAISE(ABORT, 'immutable runtime version'); END;
CREATE TRIGGER runtime_flow_version_immutable_update BEFORE UPDATE ON runtime_flow_versions
BEGIN SELECT RAISE(ABORT, 'immutable runtime version'); END;
CREATE TRIGGER runtime_flow_version_immutable_delete BEFORE DELETE ON runtime_flow_versions
BEGIN SELECT RAISE(ABORT, 'immutable runtime version'); END;
