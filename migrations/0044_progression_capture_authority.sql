-- #104: trusted release admission and irreversible capture boundaries. No historical enablement.
CREATE TABLE progression_capture_deployments (
  id TEXT PRIMARY KEY NOT NULL,
  resource_role TEXT NOT NULL CHECK (resource_role IN ('production', 'preview')),
  worker_version_id TEXT NOT NULL,
  worker_version_tag TEXT NOT NULL,
  release_message TEXT NOT NULL,
  evidence TEXT NOT NULL UNIQUE,
  verified_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at TEXT,
  CHECK (revoked_at IS NULL OR revoked_at >= verified_at)
);
CREATE UNIQUE INDEX progression_capture_active_deployment
  ON progression_capture_deployments(resource_role) WHERE revoked_at IS NULL;

CREATE TABLE progression_capture_epochs (
  generation TEXT PRIMARY KEY NOT NULL CHECK (generation LIKE 'business:%'),
  resource_role TEXT NOT NULL CHECK (resource_role IN ('production', 'preview')),
  campaign_id TEXT NOT NULL,
  flow_id TEXT NOT NULL,
  deployment_id TEXT NOT NULL,
  enabled_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  disabled_at TEXT,
  ingestion_until TEXT,
  ingestion_evidence TEXT,
  CHECK (disabled_at IS NULL OR disabled_at >= enabled_at),
  CHECK ((ingestion_until IS NULL) = (ingestion_evidence IS NULL)),
  CHECK (ingestion_until IS NULL OR ingestion_until >= enabled_at),
  FOREIGN KEY (deployment_id) REFERENCES progression_capture_deployments(id)
);
CREATE UNIQUE INDEX progression_capture_active_scope
  ON progression_capture_epochs(resource_role,campaign_id,flow_id) WHERE disabled_at IS NULL;
CREATE INDEX progression_capture_epoch_history
  ON progression_capture_epochs(resource_role,campaign_id,flow_id,enabled_at);

CREATE TRIGGER progression_capture_deployment_immutable
BEFORE UPDATE ON progression_capture_deployments
WHEN OLD.id IS NOT NEW.id OR OLD.resource_role IS NOT NEW.resource_role
  OR OLD.worker_version_id IS NOT NEW.worker_version_id OR OLD.worker_version_tag IS NOT NEW.worker_version_tag
  OR OLD.release_message IS NOT NEW.release_message OR OLD.evidence IS NOT NEW.evidence
  OR OLD.verified_at IS NOT NEW.verified_at
  OR (OLD.revoked_at IS NOT NULL AND OLD.revoked_at IS NOT NEW.revoked_at)
BEGIN SELECT RAISE(ABORT,'capture deployment is immutable'); END;

CREATE TRIGGER progression_capture_deployment_revoke
AFTER UPDATE OF revoked_at ON progression_capture_deployments
WHEN NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL
BEGIN
  UPDATE progression_capture_epochs SET disabled_at = MAX(enabled_at,NEW.revoked_at)
  WHERE deployment_id=NEW.id AND disabled_at IS NULL;
END;

CREATE TRIGGER progression_capture_epoch_immutable
BEFORE UPDATE ON progression_capture_epochs
WHEN OLD.generation IS NOT NEW.generation OR OLD.resource_role IS NOT NEW.resource_role
  OR OLD.campaign_id IS NOT NEW.campaign_id OR OLD.flow_id IS NOT NEW.flow_id
  OR OLD.deployment_id IS NOT NEW.deployment_id OR OLD.enabled_at IS NOT NEW.enabled_at
  OR (OLD.disabled_at IS NOT NULL AND OLD.disabled_at IS NOT NEW.disabled_at)
BEGIN SELECT RAISE(ABORT,'capture epoch is immutable'); END;

-- The same transaction that changes eligibility closes the old epoch; turning a setting back on cannot reopen it.
CREATE TRIGGER progression_capture_flow_change
AFTER UPDATE OF collect_clicks,landing_offer_mode,state,archived_at,campaign_id,schema_revision ON flows
WHEN OLD.collect_clicks IS NOT NEW.collect_clicks OR OLD.landing_offer_mode IS NOT NEW.landing_offer_mode
  OR OLD.state IS NOT NEW.state OR OLD.archived_at IS NOT NEW.archived_at
  OR OLD.campaign_id IS NOT NEW.campaign_id OR OLD.schema_revision IS NOT NEW.schema_revision
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE flow_id=CAST(OLD.id AS TEXT) AND disabled_at IS NULL;
END;
CREATE TRIGGER progression_capture_flow_delete AFTER DELETE ON flows
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE flow_id=CAST(OLD.id AS TEXT) AND disabled_at IS NULL;
END;
CREATE TRIGGER progression_capture_campaign_change
AFTER UPDATE OF state,archived_at ON campaigns
WHEN OLD.state IS NOT NEW.state OR OLD.archived_at IS NOT NEW.archived_at
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE campaign_id=CAST(OLD.id AS TEXT) AND disabled_at IS NULL;
END;
CREATE TRIGGER progression_capture_campaign_delete AFTER DELETE ON campaigns
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE campaign_id=CAST(OLD.id AS TEXT) AND disabled_at IS NULL;
END;
CREATE TRIGGER progression_capture_privacy_insert AFTER INSERT ON app_settings WHEN NEW.key='privacy'
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL;
END;
CREATE TRIGGER progression_capture_privacy_update
AFTER UPDATE OF key,value ON app_settings
WHEN (OLD.key='privacy' OR NEW.key='privacy') AND (OLD.key IS NOT NEW.key OR OLD.value IS NOT NEW.value)
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL;
END;
CREATE TRIGGER progression_capture_privacy_delete AFTER DELETE ON app_settings WHEN OLD.key='privacy'
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL;
END;
