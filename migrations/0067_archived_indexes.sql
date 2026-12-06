-- 0067_archived_indexes.sql —— #960(S1) 管理端/状态页全表 COUNT 读放大：为实体归档谓词补索引。
-- system-status 的 `entities` 聚合对 7 张实体表做 `SELECT COUNT(*) ... WHERE archived_at IS NULL`
-- （无归档索引 → 全表扫描，D1 读放大）。补复合过滤索引后走 index-only 扫描，显著降低行读。
-- expand-only：仅加索引，不改列/行；`IF NOT EXISTS` 幂等，旧数据无迁移负担。
CREATE INDEX IF NOT EXISTS idx_campaigns_archived ON campaigns(archived_at);
CREATE INDEX IF NOT EXISTS idx_offers_archived ON offers(archived_at);
CREATE INDEX IF NOT EXISTS idx_flows_archived ON flows(archived_at);
CREATE INDEX IF NOT EXISTS idx_landings_archived ON landings(archived_at);
CREATE INDEX IF NOT EXISTS idx_sources_archived ON sources(archived_at);
CREATE INDEX IF NOT EXISTS idx_networks_archived ON networks(archived_at);
CREATE INDEX IF NOT EXISTS idx_domains_archived ON domains(archived_at);