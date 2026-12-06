-- 0068_alarm_rules.sql —— Q3 #953/#929：指标告警规则表。
-- 存规则定义（metric/阈值/冷却/通道），供 cron 定时评估（评估引擎见 src/lib/alarm-rules.ts #1004）。
-- expand-only：仅新增一张表；不改既有表/列/行。
CREATE TABLE IF NOT EXISTS alarm_rules (
  id TEXT PRIMARY KEY,
  metric TEXT NOT NULL CHECK (metric IN ('roi','conversionDrop','capHit')),
  channel TEXT NOT NULL DEFAULT 'feishu',
  roi_below REAL,
  conversion_drop_rate REAL,
  cap_ratio REAL,
  cooldown_ms INTEGER NOT NULL DEFAULT 3600000,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_alarm_rules_enabled ON alarm_rules(enabled);