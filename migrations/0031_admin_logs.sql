-- #137 PR-1：admin_logs 表——postback 出站日志/流量审计/后续 cron 日志统一落痕。
-- 软指标表：写入失败不阻断主流程（postback 转化已幂等落库）；按 created_at 定期清理。
-- 索引策略：created_at 按日期范围查询，category+entity 按审计维度过滤。
CREATE TABLE IF NOT EXISTS admin_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  category    TEXT NOT NULL DEFAULT 'postback',  -- postback|cron|import|maintenance
  entity_type TEXT,                              -- campaign_id|source_id|network_id（关联维度）
  entity_id   TEXT,
  action      TEXT NOT NULL,                     -- outbound_fetch|rollup|import_conversions
  method      TEXT,                              -- GET|POST（postback 专用）
  url         TEXT,                              -- 出站 URL（postback 专用）
  status      INTEGER,                           -- HTTP 状态码（postback 专用）
  error       TEXT,                              -- 错误信息（timeout|fetch failed）
  latency_ms  INTEGER,                           -- 延迟毫秒（postback 专用）
  metadata    TEXT,                              -- JSON 格式扩展字段（按 category 自由扩展）
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created ON admin_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_admin_logs_category ON admin_logs(category, entity_type, entity_id);

-- Schema version bump: 1.28.0 → 1.29.0
UPDATE app_meta SET value = '1.29.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
