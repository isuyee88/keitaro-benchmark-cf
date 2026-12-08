-- 0076_landing_routing_rules.sql —— 着陆页内置条件分流规则与 A/B Test 变体池（expand-only）。
-- 存储：routing_rules TEXT（JSON 数组，每条规则含 name/filters/variants[{type,weight,html,url,redirect_type,action_type,action_payload}]）。
-- 兼容：既有行该列为 NULL，直接走着陆页默认内容/动作。
ALTER TABLE landings ADD COLUMN routing_rules TEXT;
UPDATE app_meta SET value = '1.62.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
