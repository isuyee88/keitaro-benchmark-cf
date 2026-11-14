-- Configuration changes can invalidate an admitted v2 delivery without rotating
-- the Flow schema UUID. Close its capture interval in the same transaction;
-- restoring the previous configuration never reopens a historical interval.
-- Migration 0044 retains the existing mode, revision, state and privacy guards.
CREATE INDEX progression_capture_active_flow ON progression_capture_epochs(flow_id) WHERE disabled_at IS NULL;

CREATE TRIGGER progression_capture_flow_delivery_change
AFTER UPDATE OF landing_id,offer_id,offer_selection,schema_type,action_type,action_payload,direct_url ON flows
WHEN (OLD.landing_offer_mode='paired' AND (
    (OLD.landing_id IS NOT NEW.landing_id AND (
      NOT EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=OLD.id AND r.weight>0)
      OR EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=OLD.id AND r.weight>0 AND COALESCE(r.landing_id,'')='')))
    OR (OLD.offer_id IS NOT NEW.offer_id AND (
      NOT EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=OLD.id AND r.weight>0)
      OR EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=OLD.id AND r.weight>0 AND COALESCE(r.offer_id,'')='')))))
  OR OLD.offer_selection IS NOT NEW.offer_selection OR OLD.schema_type IS NOT NEW.schema_type
  OR OLD.action_type IS NOT NEW.action_type OR OLD.action_payload IS NOT NEW.action_payload
  OR OLD.direct_url IS NOT NEW.direct_url
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE flow_id=CAST(OLD.id AS TEXT) AND disabled_at IS NULL;
END;

CREATE TRIGGER progression_capture_pair_insert AFTER INSERT ON flow_schema_rows
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND flow_id IN (
    SELECT CAST(id AS TEXT) FROM flows WHERE id=NEW.flow_id AND landing_offer_mode='paired');
END;
CREATE TRIGGER progression_capture_pair_update
AFTER UPDATE OF flow_id,landing_id,offer_id,weight,position ON flow_schema_rows
WHEN OLD.flow_id IS NOT NEW.flow_id OR OLD.weight IS NOT NEW.weight OR OLD.position IS NOT NEW.position
  OR ((OLD.weight>0 OR NEW.weight>0) AND
    (OLD.landing_id IS NOT NEW.landing_id OR OLD.offer_id IS NOT NEW.offer_id))
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND flow_id IN (
    SELECT CAST(id AS TEXT) FROM flows WHERE id IN (OLD.flow_id,NEW.flow_id) AND landing_offer_mode='paired');
END;
CREATE TRIGGER progression_capture_pair_delete AFTER DELETE ON flow_schema_rows
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND flow_id IN (
    SELECT CAST(id AS TEXT) FROM flows WHERE id=OLD.flow_id AND landing_offer_mode='paired');
END;

CREATE TRIGGER progression_capture_landing_pool_insert AFTER INSERT ON flow_landing_pool
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND flow_id IN (
    SELECT CAST(id AS TEXT) FROM flows WHERE id=NEW.flow_id AND landing_offer_mode='independent');
END;
CREATE TRIGGER progression_capture_landing_pool_update
AFTER UPDATE OF flow_id,landing_id,weight,position ON flow_landing_pool
WHEN OLD.flow_id IS NOT NEW.flow_id OR OLD.landing_id IS NOT NEW.landing_id
  OR OLD.weight IS NOT NEW.weight OR OLD.position IS NOT NEW.position
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND flow_id IN (
    SELECT CAST(id AS TEXT) FROM flows WHERE id IN (OLD.flow_id,NEW.flow_id) AND landing_offer_mode='independent');
END;
CREATE TRIGGER progression_capture_landing_pool_delete AFTER DELETE ON flow_landing_pool
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND flow_id IN (
    SELECT CAST(id AS TEXT) FROM flows WHERE id=OLD.flow_id AND landing_offer_mode='independent');
END;
CREATE TRIGGER progression_capture_offer_pool_insert AFTER INSERT ON flow_offer_pool
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND flow_id IN (
    SELECT CAST(id AS TEXT) FROM flows WHERE id=NEW.flow_id AND landing_offer_mode='independent');
END;
CREATE TRIGGER progression_capture_offer_pool_update
AFTER UPDATE OF flow_id,offer_id,weight,position ON flow_offer_pool
WHEN OLD.flow_id IS NOT NEW.flow_id OR OLD.offer_id IS NOT NEW.offer_id
  OR OLD.weight IS NOT NEW.weight OR OLD.position IS NOT NEW.position
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND flow_id IN (
    SELECT CAST(id AS TEXT) FROM flows WHERE id IN (OLD.flow_id,NEW.flow_id) AND landing_offer_mode='independent');
END;
CREATE TRIGGER progression_capture_offer_pool_delete AFTER DELETE ON flow_offer_pool
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND flow_id IN (
    SELECT CAST(id AS TEXT) FROM flows WHERE id=OLD.flow_id AND landing_offer_mode='independent');
END;

CREATE TRIGGER progression_capture_landing_delivery_change
AFTER UPDATE OF html,type,url,redirect_type,state,archived_at ON landings
WHEN OLD.html IS NOT NEW.html OR OLD.type IS NOT NEW.type OR OLD.url IS NOT NEW.url
  OR OLD.redirect_type IS NOT NEW.redirect_type OR OLD.state IS NOT NEW.state
  OR OLD.archived_at IS NOT NEW.archived_at
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND flow_id IN (
    SELECT CAST(f.id AS TEXT) FROM flows f WHERE
      (f.landing_offer_mode='independent' AND EXISTS (
        SELECT 1 FROM flow_landing_pool p WHERE p.flow_id=f.id AND p.weight>0 AND p.landing_id=NEW.id))
      OR (f.landing_offer_mode='paired' AND (
        EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=f.id AND r.weight>0
          AND COALESCE(NULLIF(r.landing_id,''),NULLIF(f.landing_id,''),'')=CAST(NEW.id AS TEXT))
        OR (f.landing_id=CAST(NEW.id AS TEXT)
          AND NOT EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=f.id AND r.weight>0)))));
END;
CREATE TRIGGER progression_capture_landing_delivery_delete AFTER DELETE ON landings
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND flow_id IN (
    SELECT CAST(f.id AS TEXT) FROM flows f WHERE
      (f.landing_offer_mode='independent' AND EXISTS (
        SELECT 1 FROM flow_landing_pool p WHERE p.flow_id=f.id AND p.weight>0 AND p.landing_id=OLD.id))
      OR (f.landing_offer_mode='paired' AND (
        EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=f.id AND r.weight>0
          AND COALESCE(NULLIF(r.landing_id,''),NULLIF(f.landing_id,''),'')=CAST(OLD.id AS TEXT))
        OR (f.landing_id=CAST(OLD.id AS TEXT)
          AND NOT EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=f.id AND r.weight>0)))));
END;

CREATE TRIGGER progression_capture_campaign_default_offer_change
AFTER UPDATE OF default_offer_id ON campaigns
WHEN OLD.default_offer_id IS NOT NEW.default_offer_id
BEGIN
  UPDATE progression_capture_epochs SET disabled_at=MAX(enabled_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE disabled_at IS NULL AND campaign_id=CAST(OLD.id AS TEXT) AND flow_id IN (
    SELECT CAST(f.id AS TEXT) FROM flows f WHERE f.campaign_id=OLD.id AND f.landing_offer_mode='paired'
      AND COALESCE(f.offer_id,'')='' AND (
        NOT EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=f.id AND r.weight>0)
        OR EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=f.id AND r.weight>0 AND COALESCE(r.offer_id,'')='')));
END;
