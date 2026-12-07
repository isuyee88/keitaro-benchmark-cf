-- 0071_zone_conv_rollup.sql —— #986 zone×conv 归因小时物化表（优化引擎 #987 硬前置）。
-- expand-only：仅新增独立物化表与索引，不改既有表/列/行。
CREATE TABLE IF NOT EXISTS zone_conv_hourly (
  hour_utc TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  source_id TEXT NOT NULL DEFAULT '',
  zone_id TEXT NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  conversions INTEGER NOT NULL DEFAULT 0,
  spend REAL NOT NULL DEFAULT 0,
  revenue REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (hour_utc, campaign_id, zone_id)
);
CREATE INDEX IF NOT EXISTS idx_zone_conv_hourly_campaign_hour
  ON zone_conv_hourly(campaign_id, hour_utc DESC);
