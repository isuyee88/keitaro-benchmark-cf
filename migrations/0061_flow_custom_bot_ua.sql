-- 0061_flow_custom_bot_ua.sql —— #440 Flow 级自定义 Bot UA 模式。
-- 每个 Flow 可定义自己的 Bot UA 正则列表，叠加到全局 isLikelyBot / isConfiguredBot 判定。
-- 存储格式：JSON 数组 `[{pattern, enabled, comment}, ...]`（与全局 BotSettings.customUaPatterns 结构对齐，但 Flow 独立维护）。
-- 默认 NULL = 不额外判定，沿用全局；空数组 `[]` 也是不判定（已解析但无启用项）。

ALTER TABLE flows ADD COLUMN custom_bot_ua_patterns TEXT DEFAULT NULL;

UPDATE app_meta
   SET value = '1.59.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';
