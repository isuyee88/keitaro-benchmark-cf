-- 0079_conversion_backfill_state.sql —— 转化维度回填放弃黑名单（expand-only）。
-- 回填引擎扫描 conversions 缺维度行并反查 Analytics Engine；对已确认 AE 无事件且超过老化窗口的
-- click（如纯 S2S 直传无点击、AE 采样丢弃、超过 35d 归因窗口）写入本表，Cron 不再每秒空转重复查询，
-- 省 AE 查询配额与会话时间。
CREATE TABLE IF NOT EXISTS conversion_backfill_state (
  click_id      TEXT PRIMARY KEY,
  reason        TEXT NOT NULL DEFAULT 'no_ae_event',
  last_probe_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_conversion_backfill_state_probe ON conversion_backfill_state(last_probe_at);

UPDATE app_meta SET value = '1.65.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';