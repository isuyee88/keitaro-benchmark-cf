-- 0088_cost_ledger_v2.sql —— #1193 F11：CPV 成本回写账本（expand-only 新表，不改既有表/行）。
-- 背景：0054 的 CHECK(basis_model IN ('cpc','cpm','cpa','fixed')) 无法容纳 #936 新增的 cpv；
--   既有迁移不可变、expand-only 守卫禁止重建/改名 → 新增 cpv 能力账本表（完整 5 模型枚举）。
-- 分流：写路径按模型路由（cpv → cost_writeback_ledger_v2，其余模型 → 0054 原表，见 src/lib/cost-ledger.ts）；
--   读路径 UNION 两表（GET 单条 / list / 报表 overlay），旧表数据保持可读、零回填、零窗口期。
-- 回滚：代码回退后 0054 表数据仍完整；v2 中已写入的 cpv 行保留但旧代码不读（旧表 CHECK 无法表达 cpv）。
-- 与 0054 保持列契约完全一致：幂等键 = basis_fingerprint（PRIMARY KEY），审计指纹同源。
CREATE TABLE cost_writeback_ledger_v2 (
  basis_fingerprint      TEXT PRIMARY KEY NOT NULL,
  entity_type            TEXT NOT NULL DEFAULT 'cost_scope',
  entity_id              TEXT NOT NULL,
  period_from            TEXT NOT NULL,
  period_until           TEXT,
  operator               TEXT NOT NULL,
  source                 TEXT NOT NULL CHECK (source IN ('auto_param','static','explicit')),
  basis_model            TEXT NOT NULL CHECK (basis_model IN ('cpc','cpm','cpv','cpa','fixed')),
  basis_static_cost      REAL NOT NULL DEFAULT 0,
  basis_cost_auto        INTEGER NOT NULL DEFAULT 0,
  skip_bot_cost          INTEGER NOT NULL DEFAULT 0,
  filters_json           TEXT,
  clicks_count           INTEGER NOT NULL,
  total_original         REAL NOT NULL,
  total_corrected        REAL NOT NULL,
  excluded_bots_count    INTEGER NOT NULL,
  explicit_applied_count INTEGER NOT NULL,
  corrections_json       TEXT NOT NULL,
  aggregated_json        TEXT NOT NULL,
  audit_log_fingerprint  TEXT NOT NULL,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_cost_ledger_v2_period ON cost_writeback_ledger_v2(period_from, period_until);
CREATE INDEX idx_cost_ledger_v2_entity ON cost_writeback_ledger_v2(entity_type, entity_id);
