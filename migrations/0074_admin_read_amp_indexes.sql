-- 0074_admin_read_amp_indexes.sql —— #974(S1) 消除管理端/对账/保留热点全表 SCAN。
-- expand-only：仅新增复合索引（IF NOT EXISTS），不改表结构与数据。

-- 1) 实体计数 & Group 引用计数：(archived_at, group_name)（仅含 group_name 的 6 张实体表；flows 只有 archived_at）
CREATE INDEX IF NOT EXISTS idx_campaigns_archived_group ON campaigns(archived_at, group_name);
CREATE INDEX IF NOT EXISTS idx_offers_archived_group    ON offers(archived_at, group_name);
CREATE INDEX IF NOT EXISTS idx_landings_archived_group  ON landings(archived_at, group_name);
CREATE INDEX IF NOT EXISTS idx_sources_archived_group   ON sources(archived_at, group_name);
CREATE INDEX IF NOT EXISTS idx_networks_archived_group  ON networks(archived_at, group_name);
CREATE INDEX IF NOT EXISTS idx_domains_archived_group   ON domains(archived_at, group_name);
CREATE INDEX IF NOT EXISTS idx_flows_archived_at        ON flows(archived_at);

-- 2) retention.ts 每日过期审计：范围扫描覆盖索引
CREATE INDEX IF NOT EXISTS idx_conversion_status_history_observed_at ON conversion_status_history(observed_at);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created_at ON admin_logs(created_at);
