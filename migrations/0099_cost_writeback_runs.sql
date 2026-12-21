-- #1746 C1-6：cost_writeback 原子幂等运行记录表（expand-only）。
-- 以 idempotency_key 唯一约束替代先查后插 admin_logs 的竞态窗口。
CREATE TABLE IF NOT EXISTS cost_writeback_runs (
  idempotency_key TEXT PRIMARY KEY,
  operator TEXT NOT NULL,
  source TEXT NOT NULL,
  from_iso TEXT NOT NULL,
  until_iso TEXT,
  clicks_count INTEGER NOT NULL,
  entries_count INTEGER NOT NULL,
  total_original REAL NOT NULL,
  total_corrected REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
