-- 0009_campaign_default_source.sql —— F2：Campaign 级默认流量源。
-- 点击的 sourceId 优先级：查询参数 > token 绑定 > campaigns.default_source_id > 空串。
-- 可空无默认：NULL 表示未配置（不写 KV 键），不是非法值。
ALTER TABLE campaigns ADD COLUMN default_source_id TEXT;

UPDATE app_meta
   SET value = '1.7.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';
