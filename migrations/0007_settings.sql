-- 0007_settings.sql —— M6.4 后台设置持久化。
-- 一页一个 key（main/bots/system/privacy/postback/custom_metrics/conversion_types/geo_profiles），
-- value 为 JSON 文本；默认值在 src/lib/settings.ts，缺行即默认。
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

UPDATE app_meta
   SET value = '1.5.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';
