-- M4a: conversions + conversion_attribution 真表（postback 幂等落库 / 归因背填）。
-- 字段契约 = docs/db-plan.md §3.7/§3.8 冻结（IF NOT EXISTS 幂等）。
-- conversions.conversion_id = 幂等事务键（网络侧唯一），UNIQUE 硬化；
-- 点击**不进**此表（职责铁律：点击只进 AE，转化只进 D1）。
CREATE TABLE IF NOT EXISTS conversions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  conversion_id TEXT NOT NULL,               -- 网络侧唯一事务 id（幂等键，90-PLAN §T04）
  click_id      TEXT NOT NULL,               -- 归因关联键（← AE b1 clickId）
  campaign_id   TEXT,                        -- 冗余快照（AE index1；ON CONFLICT 时无需回查 AE）
  offer_id      TEXT,
  flow_id       TEXT,
  landing_id    TEXT,
  source_id     TEXT,
  status        TEXT NOT NULL DEFAULT 'approved',      -- 归一桶 approved|rejected（api-plan §5.4 #4）
  status_raw    TEXT NOT NULL DEFAULT '',              -- 原始 status（审计；api-plan §5.4 #4）
  revenue       REAL NOT NULL DEFAULT 0,
  payout        REAL NOT NULL DEFAULT 0,
  is_unique     INTEGER NOT NULL DEFAULT 0,  -- 唯一转化（去重于 visitor/offer 级，◪ 口径）
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversions_cid ON conversions(conversion_id);
CREATE INDEX IF NOT EXISTS idx_conversions_click ON conversions(click_id);
CREATE INDEX IF NOT EXISTS idx_conversions_campaign ON conversions(campaign_id);

-- 归因映射冗余（M4 由转化后处理背填，见 db-plan §3.8）；归因读模型已按本表字段查询
--（M4-gate：表缺失返 null，attribution.test.ts 覆盖）。
CREATE TABLE IF NOT EXISTS conversion_attribution (
  click_id      TEXT PRIMARY KEY,            -- 归因主键（← AE b1）
  campaign_id   TEXT NOT NULL,
  offer_id      TEXT NOT NULL,
  flow_id       TEXT,
  landing_id    TEXT,
  source_id     TEXT,
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_attribution_offer ON conversion_attribution(offer_id);