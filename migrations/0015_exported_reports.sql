-- 0015_exported_reports.sql —— F7 #34 Exported reports 存储。
-- 记录每次前端导出的报表：内容存 D1（管理员内网管理用途，非点击热路径），列表页可重下载/删除。
CREATE TABLE IF NOT EXISTS exported_reports (
  id TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'csv',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  content TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_exported_reports_created_at
  ON exported_reports (created_at DESC);

UPDATE app_meta SET value = '1.13.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';