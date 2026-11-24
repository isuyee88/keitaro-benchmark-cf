-- 0062_campaign_bot_policy.sql —— campaign 级 bot 策略（expand-only）
ALTER TABLE campaigns ADD COLUMN bot_policy TEXT NOT NULL DEFAULT 'off';
ALTER TABLE campaigns ADD COLUMN bot_min_verdict TEXT NOT NULL DEFAULT 'confirmed';
ALTER TABLE campaigns ADD COLUMN bot_redirect TEXT;

UPDATE app_meta
   SET value = '1.60.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';