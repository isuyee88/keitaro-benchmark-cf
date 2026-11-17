-- 0056_offer_capacity_counters.sql —— #379 每个 Offer 的物化容量计数（expand-only 新表，不改既有表/行）。
-- 背景：点击路径曾按每次点击运行 USAGE_SQL（LEFT JOIN conversions + COUNT(c.id)），
--   对已开 cap 的 Offer 扫描其全部 capacity_counted=1 的转化行（D1 读到 O(conversions)），
--   拖累配额与延迟。本表把计数物化为每个 Offer 一行，点击读变成 O(1)（读 offer 行 + 读计数行）。
--   写入侧与转化 INSERT 同一 D1 batch 原子递增（见 src/lib/conversions.ts）；
--   漂移由每日对账自愈（见 src/lib/offer-capacity-count-reconcile.ts）。
-- 字段：
--   total_used = 该 Offer 名下 capacity_counted=1 的转化总数（lifetime）。
--   day_key    = 最后递增所在民事日（offer 的 conversion_timezone 下的本地日期 YYYY-MM-DD，
--                与 offerCapacityDay() 同口径）。day_used 只对应当天。
--   day_used   = day_key 当天的 capacity_counted=1 转化数。
--   注：一行只保存"最近一天"；跨天拆分在递增时按 day_key 判断（同天累加、异天重置）。
CREATE TABLE offer_capacity_counters (
  offer_id   TEXT PRIMARY KEY NOT NULL, -- 每个 Offer 一行；PK 即 offer_id 索引
  total_used INTEGER NOT NULL DEFAULT 0,
  day_key    TEXT,
  day_used   INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- 回填：为已存在 counted 转化的既有 Offer 预建计数行，避免上线后到首次日对账前 daily 缺口导致超发。
-- total_used 精确回填；day_key/day_used 置空由首次对账补齐（新转化一旦落地即在同 batch 递增修好）。
INSERT INTO offer_capacity_counters (offer_id, total_used, day_key, day_used, updated_at)
SELECT c.offer_id, COUNT(*), NULL, 0, strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM conversions c
 WHERE c.capacity_counted = 1 AND c.offer_id IS NOT NULL
 GROUP BY c.offer_id;

UPDATE app_meta
   SET value = '1.32.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';