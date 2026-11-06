-- 0021_campaign_code_settings.sql —— #71 Tracking tab 对齐 Keitaro：Code settings 三开关。
-- send_se_referrer（Send se_referrer）、use_title_as_keyword（Use <title> as keyword）、
-- send_query_params（Send query params）。INTEGER 0/1，默认 0（默认关闭，与 Keitaro 默认一致）。
-- Tracking method（JS link / landing code）与 URL query 展示是链接签发期的 UI 语义，
-- 不持久化到 campaign 行；本迁移只落三开关列。
ALTER TABLE campaigns ADD COLUMN send_se_referrer     INTEGER NOT NULL DEFAULT 0 CHECK (send_se_referrer IN (0,1));
ALTER TABLE campaigns ADD COLUMN use_title_as_keyword INTEGER NOT NULL DEFAULT 0 CHECK (use_title_as_keyword IN (0,1));
ALTER TABLE campaigns ADD COLUMN send_query_params    INTEGER NOT NULL DEFAULT 0 CHECK (send_query_params IN (0,1));

UPDATE app_meta SET value = '1.19.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
