-- 0013_campaign_lists.sql —— F7 #9 Campaign 黑白名单。
-- 规则为 JSON 数组 [{type:"ip"|"country"|"ua"|"referrer", value:string}]；
-- list_mode 决定双方都命中时的优先级；block_redirect 为命中后的可选跳转。
ALTER TABLE campaigns ADD COLUMN blacklist TEXT;
ALTER TABLE campaigns ADD COLUMN whitelist TEXT;
ALTER TABLE campaigns ADD COLUMN list_mode TEXT NOT NULL DEFAULT 'blacklist';
ALTER TABLE campaigns ADD COLUMN block_redirect TEXT;

UPDATE app_meta SET value = '1.11.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
