-- 0028_monitoring_tasks.sql —— #106 Flow Monitoring S1（任务 CRUD + 手动 Run）。
-- expand-only：纯新增表+索引，无 RENAME/DROP，CI 自动通道可 apply。
-- 一 flow 多任务（Keitaro streams Monitoring tab）：Target(url|offer) × Condition × Action 四要素；
-- S1 手动 Run 只做条件求值并落 last_run_at/last_result，action 执行与 cron 消费在 S2（#106 计划）。

CREATE TABLE monitoring_tasks (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  flow_id          INTEGER NOT NULL,
  target_type      TEXT NOT NULL,             -- url | offer（url=target_value 字面量；offer=按 id 运行时解析 offers.url）
  target_value     TEXT NOT NULL,
  condition_type   TEXT NOT NULL,             -- url_is_down | contains | not_contains | always
  condition_value  TEXT,                      -- contains/not_contains 关键词（其余为 NULL）
  action_type      TEXT NOT NULL,             -- disable_flow | replace_direct_url | webhook（S1 仅存储，S2 执行）
  action_value     TEXT,                      -- 替换 URL / webhook URL（disable_flow 为 NULL）
  interval_minutes INTEGER NOT NULL DEFAULT 15,
  state            TEXT NOT NULL DEFAULT 'active',  -- active | paused（paused 不参与 S2 到期筛选）
  last_run_at      TEXT,
  last_result      TEXT,                      -- met:* | not_met:* | error:*（求值结论 + 简短成因）
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_mt_flow ON monitoring_tasks(flow_id);
-- S2 到期筛选：state='active' AND (last_run_at IS NULL OR last_run_at + interval <= now)
CREATE INDEX IF NOT EXISTS idx_mt_due ON monitoring_tasks(state, last_run_at);

UPDATE app_meta SET value = '1.26.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
