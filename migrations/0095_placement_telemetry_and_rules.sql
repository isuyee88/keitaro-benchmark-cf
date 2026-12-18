-- 0095_placement_telemetry_and_rules.sql —— #1554 前端行为遥测与三层漏斗自动止损规则引擎。
-- expand-only：仅新增四张独立表与索引，不改既有表/列/行。

CREATE TABLE IF NOT EXISTS placement_stats (
  campaign_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  source_id TEXT NOT NULL DEFAULT '',
  clicks INTEGER NOT NULL DEFAULT 0,
  unique_clicks INTEGER NOT NULL DEFAULT 0,
  interactive_visitors INTEGER NOT NULL DEFAULT 0,
  total_active_dwell_ms INTEGER NOT NULL DEFAULT 0,
  scroll_to_offer1_count INTEGER NOT NULL DEFAULT 0,
  lp_clicks INTEGER NOT NULL DEFAULT 0,
  conversions INTEGER NOT NULL DEFAULT 0,
  spend REAL NOT NULL DEFAULT 0,
  revenue REAL NOT NULL DEFAULT 0,
  avg_payout REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'alerted', 'bid_lowered', 'blocked')),
  last_rule_tier TEXT CHECK (last_rule_tier IN ('L1', 'L2', 'L3')),
  last_triggered_at INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (campaign_id, site_id)
);
CREATE INDEX IF NOT EXISTS idx_placement_stats_campaign_status ON placement_stats(campaign_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_placement_stats_status ON placement_stats(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS placement_telemetry_dedup (
  event_id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_placement_telemetry_dedup_received ON placement_telemetry_dedup(received_at);

CREATE TABLE IF NOT EXISTS placement_stop_loss_rules (
  campaign_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  mode TEXT NOT NULL DEFAULT 'dry_run' CHECK (mode IN ('dry_run', 'semi_auto', 'auto')),
  l1_min_clicks INTEGER NOT NULL DEFAULT 60,
  l1_max_avg_dwell_ms INTEGER NOT NULL DEFAULT 3000,
  l1_min_interactive_rate REAL NOT NULL DEFAULT 0.15,
  l1_require_zero_lp_ctr INTEGER NOT NULL DEFAULT 1,
  l2_min_clicks INTEGER NOT NULL DEFAULT 120,
  l2_min_scroll_rate REAL NOT NULL DEFAULT 0.20,
  l2_lp_ctr_ratio_below_avg REAL NOT NULL DEFAULT 0.40,
  l2_action TEXT NOT NULL DEFAULT 'lower_bid' CHECK (l2_action IN ('lower_bid', 'blacklist')),
  l3_payout_multiplier REAL NOT NULL DEFAULT 1.5,
  l3_default_payout REAL NOT NULL DEFAULT 30,
  cooldown_ms INTEGER NOT NULL DEFAULT 21600000,
  platform TEXT NOT NULL DEFAULT '' CHECK (platform IN ('', 'taboola', 'outbrain', 'meta', 'custom')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS placement_rule_audit_logs (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('L1', 'L2', 'L3')),
  action TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('dry_run', 'semi_auto', 'auto')),
  reason TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  proposal_id TEXT,
  platform_status TEXT NOT NULL DEFAULT 'skipped',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_placement_audit_campaign_created ON placement_rule_audit_logs(campaign_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_placement_audit_site_created ON placement_rule_audit_logs(site_id, created_at DESC);
