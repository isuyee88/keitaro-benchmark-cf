-- 0011_flow_filters.sql —— F3 二期：flow 过滤器与权重轮换。
-- filters: JSON 文本（{country?,device?,sourceId?,subId?: string[]}），空/NULL = 不过滤。
-- weight: 相对权重（0 = 不参与轮换）；position: 同权重时的稳定排序位。
ALTER TABLE flows ADD COLUMN filters TEXT;
ALTER TABLE flows ADD COLUMN weight INTEGER NOT NULL DEFAULT 100;
ALTER TABLE flows ADD COLUMN position INTEGER NOT NULL DEFAULT 0;

UPDATE app_meta
   SET value = '1.9.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';
