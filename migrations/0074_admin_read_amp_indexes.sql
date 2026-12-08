-- 0074_admin_read_amp_indexes.sql —— #974(S1) 消除管理端/对账/保留热点全表 SCAN。
-- expand-only：仅新增复合索引（IF NOT EXISTS），不改表结构与数据。
-- 注意：group_name 置于首列，避免与既有的 idx_*_created_int(archived_at, created_at) 冲突（空库下前缀 archived_at 会让 SQLite 弃用 created_at 索引）。

-- 1) Group 引用计数：(group_name, archived_at)（仅含 group_name 的 6 张实体表）
CREATE INDEX IF NOT EXISTS idx_campaigns_group_archived ON campaigns(group_name, archived_at);
CREATE INDEX IF NOT EXISTS idx_offers_group_archived    ON offers(group_name, archived_at);
CREATE INDEX IF NOT EXISTS idx_landings_group_archived  ON landings(group_name, archived_at);
CREATE INDEX IF NOT EXISTS idx_sources_group_archived   ON sources(group_name, archived_at);
CREATE INDEX IF NOT EXISTS idx_networks_group_archived  ON networks(group_name, archived_at);
CREATE INDEX IF NOT EXISTS idx_domains_group_archived   ON domains(group_name, archived_at);

-- 2) retention.ts 每日过期审计：范围扫描覆盖索引
CREATE INDEX IF NOT EXISTS idx_conversion_status_history_observed_at ON conversion_status_history(observed_at);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created_at ON admin_logs(created_at);
