-- 0070_sync_jobs_and_proposals.sql —— #984 sync_jobs 注册表 + #985/#987 优化引擎提案表。
-- expand-only：仅新增两张独立表与索引，不改既有表/列/行。

CREATE TABLE IF NOT EXISTS sync_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  target_id TEXT,
  schedule TEXT NOT NULL DEFAULT 'hourly',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_status TEXT,
  last_error TEXT,
  cursor TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sync_jobs_kind_enabled ON sync_jobs(kind, enabled);

CREATE TABLE IF NOT EXISTS optimization_proposals (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('zone','flow','offer','campaign')),
  target_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('pause','blacklist','scale_up','lower_bid')),
  reason TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','executed','expired')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_proposals_status_created ON optimization_proposals(status, created_at DESC);
