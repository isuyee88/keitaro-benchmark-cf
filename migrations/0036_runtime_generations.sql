-- Campaign visitor binding epochs do not follow display metadata timestamps.
ALTER TABLE campaigns ADD COLUMN binding_generation TEXT NOT NULL DEFAULT 'legacy';
UPDATE campaigns SET binding_generation = lower(hex(randomblob(16)));
CREATE TRIGGER campaign_binding_generation_insert AFTER INSERT ON campaigns
BEGIN
  UPDATE campaigns SET binding_generation = lower(hex(randomblob(16))) WHERE id = NEW.id;
END;
CREATE TRIGGER campaign_binding_generation_update AFTER UPDATE OF bind_visitors, cookies_ttl ON campaigns
WHEN OLD.bind_visitors IS NOT NEW.bind_visitors OR OLD.cookies_ttl IS NOT NEW.cookies_ttl
BEGIN
  UPDATE campaigns SET binding_generation = lower(hex(randomblob(16))) WHERE id = NEW.id;
END;

-- A separate edit CAS protects non-Schema changes while preserving schema history.
ALTER TABLE flows ADD COLUMN runtime_revision TEXT NOT NULL DEFAULT 'legacy';
CREATE TRIGGER flow_runtime_revision_update AFTER UPDATE OF
  campaign_id, name, offer_id, landing_id, is_default, state, filters, weight, position,
  collect_clicks, schema_type, offer_selection, landing_offer_mode, schema_revision,
  direct_url, action_type, action_payload, monitoring, notes, archived_at ON flows
WHEN NEW.runtime_revision = OLD.runtime_revision
BEGIN
  UPDATE flows SET runtime_revision = lower(hex(randomblob(16))) WHERE id = NEW.id;
END;
