-- 0096_placement_stats_hourly.sql —— #1689 Phase 2 P1 滚动时间窗与 L3 转化延迟缓冲。
-- expand-only：新增小时粒度媒体位统计桶表，并为 placement_stop_loss_rules 增加 l3_min_age_hours（默认 0 保持向后兼容）。

CREATE TABLE IF NOT EXISTS placement_stats_hourly (
  campaign_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  hour_bucket INTEGER NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  unique_clicks INTEGER NOT NULL DEFAULT 0,
  interactive_visitors INTEGER NOT NULL DEFAULT 0,
  total_active_dwell_ms INTEGER NOT NULL DEFAULT 0,
  scroll_to_offer1_count INTEGER NOT NULL DEFAULT 0,
  lp_clicks INTEGER NOT NULL DEFAULT 0,
  conversions INTEGER NOT NULL DEFAULT 0,
  spend REAL NOT NULL DEFAULT 0,
  revenue REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (campaign_id, site_id, hour_bucket)
);
CREATE INDEX IF NOT EXISTS idx_placement_stats_hourly_bucket ON placement_stats_hourly(hour_bucket);
CREATE INDEX IF NOT EXISTS idx_placement_stats_hourly_campaign_bucket ON placement_stats_hourly(campaign_id, hour_bucket DESC);

ALTER TABLE placement_stop_loss_rules ADD COLUMN l3_min_age_hours REAL NOT NULL DEFAULT 0;
