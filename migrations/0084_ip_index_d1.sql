-- 0084_ip_index_d1.sql —— IP 信誉索引 D1 窄表（读取走 D1 读复制就近副本，消除每 colo 首桶 KV 冷读）。
-- expand-only：只加表/列/索引并更新 app_meta.schema_version，不改不删既有对象。
-- 写入侧：rebuildIpReputationIndex（定时抓取更新 + 手动重建端点共用）在写 KV 的同时双写本表；
-- 存量迁移：ops/scripts/dev/ipdb-to-d1.mjs 把当前 KV 代际桶一次性灌入。

CREATE TABLE IF NOT EXISTS ip_index_buckets (
  generation TEXT NOT NULL,
  family TEXT NOT NULL CHECK (family IN ('v4','v6')),
  bucket TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (generation, family, bucket)
);
CREATE INDEX IF NOT EXISTS idx_ip_index_buckets_gen ON ip_index_buckets(generation, family, bucket);

UPDATE app_meta SET value = '1.70.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
