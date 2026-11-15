-- 0054_cost_writeback_ledger.sql —— #135 成本回写账本（expand-only 新表，不改既有表/行）。
-- 语义：把 cost-writeback 的**确定**修正结果持久化，供报表 overlay 与审计回读。
-- 幂等键 = basis_fingerprint（即 costWritebackFingerprint：谁 × 口径 × scope + source），
--   与 cost-writeback.ts / admin_logs.entity_id 严格同一指纹（不建第二套）。
--   PRIMARY KEY 即 UNIQUE —— 同 scope 同口径重复写入天然幂等（INSERT OR IGNORE / ON CONFLICT DO NOTHING）。
-- entity_id：scope 复合标识（from/until/filters 摘要），文档化检索用；非独立幂等契约。
-- corrections_json：逐点击修正（CLICK_COST 序列化）；aggregated_json：按维度键聚合（overlay 数据源）。
-- audit_log_fingerprint：与 admin_logs(category='cost_writeback', action='writeback_cost', entity_id=指纹) 关联。
CREATE TABLE cost_writeback_ledger (
  basis_fingerprint      TEXT PRIMARY KEY NOT NULL, -- 幂等键 = costWritebackFingerprint
  entity_type            TEXT NOT NULL DEFAULT 'cost_scope',
  entity_id              TEXT NOT NULL,             -- scope 复合标识（from/until/filters 摘要）
  period_from            TEXT NOT NULL,             -- 左闭区间（ISO）
  period_until           TEXT,                      -- 右开区间（ISO；空=无上界）
  operator               TEXT NOT NULL,             -- 谁（鉴权 sub）
  source                 TEXT NOT NULL CHECK (source IN ('auto_param','static','explicit')),
  basis_model            TEXT NOT NULL CHECK (basis_model IN ('cpc','cpm','cpa','fixed')),
  basis_static_cost      REAL NOT NULL DEFAULT 0,
  basis_cost_auto        INTEGER NOT NULL DEFAULT 0,
  skip_bot_cost          INTEGER NOT NULL DEFAULT 0,
  filters_json           TEXT,                      -- 维度过滤边界（JSON）
  clicks_count           INTEGER NOT NULL,
  total_original         REAL NOT NULL,
  total_corrected        REAL NOT NULL,
  excluded_bots_count    INTEGER NOT NULL,
  explicit_applied_count INTEGER NOT NULL,
  corrections_json       TEXT NOT NULL,             -- 逐点击修正（JSON）
  aggregated_json        TEXT NOT NULL,             -- 按维度键聚合（JSON，overlay 源）
  audit_log_fingerprint  TEXT NOT NULL,             -- 关联 admin_logs.entity_id
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_cost_ledger_period ON cost_writeback_ledger(period_from, period_until);
CREATE INDEX idx_cost_ledger_entity ON cost_writeback_ledger(entity_type, entity_id);