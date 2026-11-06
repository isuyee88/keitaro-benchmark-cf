-- 0025_flow_schema_rows.sql —— #104-S1 Flow 多行 rotation（issue #132）。
-- expand-only：纯新增表+索引，无 RENAME/DROP，CI 自动通道可 apply。
-- Keitaro streams.html「Schema」：flow 内多行 landing+offer 组合按相对权重再分流。

CREATE TABLE flow_schema_rows (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  flow_id    INTEGER NOT NULL,
  landing_id TEXT,
  offer_id   TEXT,
  weight     INTEGER NOT NULL DEFAULT 100,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_fsr_flow ON flow_schema_rows(flow_id);

-- 缺陷修复（本分支 EXPLAIN QUERY PLAN 实证）：0024 的 RENAME flows→flows_pre0024 把
-- 0020 建的 idx_flows_*_int 三个索引一并带去了 legacy 表（SQLite 索引跟随表改名），
-- 随后 0024 内同名 CREATE ... IF NOT EXISTS 全部 no-op → 活表 flows 零索引，
-- flows 列表查询 SCAN + TEMP B-TREE。此处 DROP legacy 表上的同名索引后重建。
DROP INDEX IF EXISTS idx_flows_campaign_int;
DROP INDEX IF EXISTS idx_flows_created_int;
DROP INDEX IF EXISTS idx_flows_legacy_int;
CREATE INDEX idx_flows_campaign_int ON flows(campaign_id);
CREATE INDEX idx_flows_created_int  ON flows(created_at DESC, id DESC);
CREATE UNIQUE INDEX idx_flows_legacy_int ON flows(legacy_id);

UPDATE app_meta SET value = '1.23.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
