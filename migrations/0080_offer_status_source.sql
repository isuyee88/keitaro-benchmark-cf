-- 0080_offer_status_source.sql —— Offer 状态来源标记（P1-o 防同步复活手动暂停）。
-- expand-only：nullable/默认值 'synced'，存量行保持 'synced'，手动改状态时置 'manual'。
ALTER TABLE offers ADD COLUMN status_source TEXT NOT NULL DEFAULT 'synced'
  CHECK (status_source IN ('synced', 'manual'));
UPDATE app_meta SET value = '1.66.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
