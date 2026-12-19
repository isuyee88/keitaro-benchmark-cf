-- 0097_exported_reports_created_by.sql —— #1198 D12 F9 导出记录创建者归属审计。
-- expand-only：为 exported_reports 增加 created_by（默认空串兼容历史行）与按创建者查询索引。

ALTER TABLE exported_reports ADD COLUMN created_by TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_exported_reports_created_by_at
  ON exported_reports (created_by, created_at DESC, id DESC);
