-- 0014_archive.sql —— F7 #7：软删除（归档）列。
-- 语义：DELETE /api/admin/<entity>/:id 改为写 archived_at；列表/详情/更新默认只看未归档行。
-- 永久删除与恢复走 /api/admin/archive/*；保留期读取 Settings → System 的 archiveRetentionDays。
ALTER TABLE offers ADD COLUMN archived_at TEXT;
ALTER TABLE campaigns ADD COLUMN archived_at TEXT;
ALTER TABLE flows ADD COLUMN archived_at TEXT;
ALTER TABLE landings ADD COLUMN archived_at TEXT;
ALTER TABLE sources ADD COLUMN archived_at TEXT;
ALTER TABLE networks ADD COLUMN archived_at TEXT;
ALTER TABLE domains ADD COLUMN archived_at TEXT;

UPDATE app_meta SET value = '1.12.0' WHERE key = 'schema_version';
