-- 0075_landing_domain_alias.sql —— 着陆页支持独立绑定域名（domain_id）与自定义 URL 别名（alias，expand-only）。
-- 1. domain_id: 关联 domains.id（TEXT，与 campaigns.domain_id 一致），用于指定该着陆页独立访问域名；
-- 2. alias: 自定义 URL 路径别名（与 campaigns.alias 一致），同一域名（或全局）下经 <origin>/<alias> 或 /lp/<alias> 访问。
-- 兼容：既有行两列为 NULL，不影响任何现网逻辑。
ALTER TABLE landings ADD COLUMN domain_id TEXT;
ALTER TABLE landings ADD COLUMN alias TEXT;
CREATE INDEX IF NOT EXISTS idx_landings_domain_alias ON landings(domain_id, alias);
UPDATE app_meta SET value = '1.61.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
