-- 0006_schema_version.sql —— M5 汇总表落地后的 schema 版本标记。
-- 0005 只建表，未改 app_meta；此处补版本号，供 /api/health 反映真实迁移水位。
UPDATE app_meta
   SET value = '1.4.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';
