-- 0093_retention_purge.sql —— #1185（D5 F3/F4 + D12）受控保留期物理清理前置（expand-only）。
-- 背景：retention 原先只有 SELECT COUNT(*) dry-run，没有任何删除路径；表只增不减会撞 D1 10 GB 硬顶。
-- 本迁移只加索引 + 审计表，不改/不删既有表与数据：
--   1) conversion_click_context 按 captured_at 截止清理需要范围索引；既有索引均以 json_extract(...) / campaign_id 开头。
--   2) retention_runs：每次物理清理（apply）的意图与结果审计；不在 retention 清理白名单内，永不被 retention purge 删除。
-- 安全默认：RETENTION_PURGE_MODE 默认 off（未配置即 off）；物理删除只能由管理员显式触发
-- （approvalRef + confirm="PURGE"），cron 每日槽只做只读 dry-run 审计，绝不自动 DELETE。
CREATE INDEX IF NOT EXISTS idx_conversion_click_context_captured_at ON conversion_click_context(captured_at);

CREATE TABLE IF NOT EXISTS retention_runs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id         TEXT    NOT NULL UNIQUE,
  mode           TEXT    NOT NULL CHECK (mode IN ('dry_run', 'purge')),
  status         TEXT    NOT NULL CHECK (status IN ('running', 'completed', 'partial', 'failed')),
  trigger_source TEXT    NOT NULL,              -- api | cli | test
  requested_by   TEXT,                          -- 管理员 sub（operator 身份）
  approval_ref   TEXT,                          -- 运维审批单号/变更单引用（apply 必填）
  started_at     TEXT    NOT NULL,
  finished_at    TEXT,
  batch_size     INTEGER,
  batches        INTEGER NOT NULL DEFAULT 0,
  total_deleted  INTEGER NOT NULL DEFAULT 0,
  truncated      INTEGER NOT NULL DEFAULT 0,    -- 1 = 触达批数/时间预算上限，仍有到期行（可重复触发续删）
  details_json   TEXT,                          -- 每表 cutoff/estimated/deleted/batches/truncated
  error          TEXT
);

CREATE INDEX IF NOT EXISTS idx_retention_runs_started_at ON retention_runs(started_at);
CREATE INDEX IF NOT EXISTS idx_retention_runs_status_started ON retention_runs(status, started_at);
