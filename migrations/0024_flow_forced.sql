-- 0024_flow_forced.sql —— #101 Flow Forced 三态落库：is_default CHECK (0,1) → (0,1,2)。
-- ⚠️ 本文件含 RENAME——CI-5 expand-only 守卫按设计拦截（deploy 中止转人工），
-- **只可 runbook 人工 apply**（ops/runbook/cicd.md §5；0022 先例）。流程：
--   1) wrangler d1 export 备份先行；2) 人工审阅本文件；3) wrangler d1 migrations apply --remote
-- 前置状态：prod flows 0 行（2026-11-06 CF API 实测）→ 数据拷贝/序号迁移均为空集，零数据风险。
-- 旧表 flows_pre0024 保留不 DROP（0022 legacy 惯例）。
-- SQLite 无法 ALTER CHECK，rebuild 是唯一路径；#73 zod 已放行 2，此迁移补齐 DB 层。

ALTER TABLE flows RENAME TO flows_pre0024;

CREATE TABLE flows (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_id      TEXT,
  campaign_id    TEXT,
  name           TEXT NOT NULL,
  offer_id       TEXT,
  landing_id     TEXT,
  is_default     INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1,2)),
  state          TEXT NOT NULL DEFAULT 'active',
  filters        TEXT,
  weight         INTEGER NOT NULL DEFAULT 100,
  position       INTEGER NOT NULL DEFAULT 0,
  collect_clicks INTEGER NOT NULL DEFAULT 1,
  schema_type    TEXT NOT NULL DEFAULT 'redirect',
  monitoring     INTEGER NOT NULL DEFAULT 0,
  notes          TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at    TEXT
);

INSERT INTO flows SELECT * FROM flows_pre0024;

-- AUTOINCREMENT 序号接续（flows_pre0024 无序号行/flows 已有行时均为安全空操作）。
INSERT INTO sqlite_sequence (name, seq)
  SELECT 'flows', seq FROM sqlite_sequence
  WHERE name = 'flows_pre0024'
    AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'flows');
UPDATE sqlite_sequence
   SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'flows_pre0024')
 WHERE name = 'flows'
   AND seq < (SELECT seq FROM sqlite_sequence WHERE name = 'flows_pre0024');

-- 索引重建（0022 惯例：活表索引名保持 *_int 后缀，不为改名增加 DROP 风险面）。
CREATE INDEX IF NOT EXISTS idx_flows_campaign_int ON flows(campaign_id);
CREATE INDEX IF NOT EXISTS idx_flows_created_int  ON flows(created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_flows_legacy_int ON flows(legacy_id);

UPDATE app_meta SET value = '1.22.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
