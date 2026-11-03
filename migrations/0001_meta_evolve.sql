-- M4a: schema_version 0.1.0 → 1.1.0（首次业务表落库合同）
-- 触发表：conversions + conversion_attribution 真表（见 0002_conversions.sql）。
UPDATE app_meta
   SET value = '1.1.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';