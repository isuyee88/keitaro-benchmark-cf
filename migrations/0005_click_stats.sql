-- 0005_click_stats.sql —— 点击多维小时汇总（AE → D1 永久化）。
-- 背景：AE 仅保留 90 天；本表由 Cron 每小时把「上一完整小时」的 AE 点击按 10 维聚合后 UPSERT 进来，
--       用于超过 90 天的历史查询。键 = 小时 + 全部维度，天然幂等；重跑同一小时只覆盖计数。
-- 维度口径：campaign=index1；offer/flow/landing/source/sub/country/device/os/browser=blob2..blob9、blob13。
-- 空维度统一写 ''（AE 侧 COALESCE），避免 SQLite NULL 破坏主键唯一性。
CREATE TABLE IF NOT EXISTS click_stats_hourly (
  hour_utc    TEXT    NOT NULL,             -- 'YYYY-MM-DDTHH:00:00.000Z'
  campaign_id TEXT    NOT NULL DEFAULT '',
  offer_id    TEXT    NOT NULL DEFAULT '',
  flow_id     TEXT    NOT NULL DEFAULT '',
  landing_id  TEXT    NOT NULL DEFAULT '',
  source_id   TEXT    NOT NULL DEFAULT '',
  sub_id      TEXT    NOT NULL DEFAULT '',
  country     TEXT    NOT NULL DEFAULT '',
  device      TEXT    NOT NULL DEFAULT '',
  os          TEXT    NOT NULL DEFAULT '',
  browser     TEXT    NOT NULL DEFAULT '',
  clicks      INTEGER NOT NULL DEFAULT 0,
  uniques     INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT    NOT NULL,
  PRIMARY KEY (hour_utc, campaign_id, offer_id, flow_id, landing_id, source_id, sub_id, country, device, os, browser)
) WITHOUT ROWID;

-- 汇总任务运行记录（每小时 1 行）：用于 Cron 观测与「某小时是否已汇总」判定。
CREATE TABLE IF NOT EXISTS rollup_runs (
  hour_utc   TEXT    PRIMARY KEY,
  rows       INTEGER NOT NULL DEFAULT 0,
  ok         INTEGER NOT NULL DEFAULT 1,
  error      TEXT,
  updated_at TEXT    NOT NULL
);
