-- PERF1: 读路径索引（降 D1 rows_read / 消除临时排序）+ schema_version 1.3.0。
-- 依据 docs/perf-ssr-plan.md §1.2：EXPLAIN QUERY PLAN 实测三条慢查询后按需添加。
-- 取舍：索引会放大写（conversions 每行多写索引行），故只补被查询证明需要的；
--       同时删除被新复合索引前缀覆盖的 idx_conversions_campaign（减少一份写放大）。
-- 全部 IF NOT EXISTS / IF EXISTS 幂等；不改任何数据。

-- 1) 汇总查询（/api/stats/summary）覆盖索引：范围列 created_at 在前，
--    其余被 SELECT/聚合引用的列跟在后面，使查询只读索引不回表。
CREATE INDEX IF NOT EXISTS idx_conversions_created_status_amounts
  ON conversions(created_at, status, revenue, payout);

-- 2) campaign 维度转化列表：等值列在前、排序列在后，消除 TEMP B-TREE。
--    旧单列索引是 (campaign_id) 前缀，被下面复合索引完全覆盖 → 删除以省写放大。
DROP INDEX IF EXISTS idx_conversions_campaign;
CREATE INDEX IF NOT EXISTS idx_conversions_campaign_created
  ON conversions(campaign_id, created_at DESC);

-- 3) 7 个对象表的管理列表：ORDER BY created_at DESC, id DESC LIMIT/OFFSET。
--    索引顺序与 ORDER BY 完全一致 → 直接顺序扫描，无临时排序。
CREATE INDEX IF NOT EXISTS idx_offers_created    ON offers(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_created ON campaigns(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_flows_created     ON flows(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_landings_created  ON landings(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sources_created    ON sources(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_networks_created  ON networks(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_domains_created   ON domains(created_at DESC, id DESC);

UPDATE app_meta
   SET value = '1.3.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';
