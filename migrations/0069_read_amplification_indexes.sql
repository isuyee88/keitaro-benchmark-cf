-- 0069_read_amplification_indexes.sql —— #974(S1) 消除通知/Cron/列表热路径全表扫描。
-- expand-only：仅新增索引（IF NOT EXISTS），不改表结构与数据。

-- 1) 通知中心 & Cron 回填：rollup_runs(ok = 0 ORDER BY updated_at DESC / hour_utc DESC)
CREATE INDEX IF NOT EXISTS idx_rollup_runs_ok_updated
  ON rollup_runs(ok, updated_at DESC);

-- 2) 通知中心出站失败：admin_logs(category = 'postback' AND action = 'outbound_fetch' ORDER BY id DESC)
CREATE INDEX IF NOT EXISTS idx_admin_logs_category_action_id
  ON admin_logs(category, action, id DESC);

-- 3) 通知中心域名失败：domains(archived_at, check_status, last_checked_at DESC)
CREATE INDEX IF NOT EXISTS idx_domains_archived_check_status
  ON domains(archived_at, check_status, last_checked_at DESC);

-- 4) Cron 空队列前置探测：postback_outbox(state)、conversion_context_jobs(state)、monitoring_tasks(state)
CREATE INDEX IF NOT EXISTS idx_postback_outbox_state
  ON postback_outbox(state);
CREATE INDEX IF NOT EXISTS idx_conversion_context_jobs_state
  ON conversion_context_jobs(state);
CREATE INDEX IF NOT EXISTS idx_monitoring_tasks_state
  ON monitoring_tasks(state);
