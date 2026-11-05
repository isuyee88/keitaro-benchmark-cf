-- 0019_settings_audit.sql —— #14 设置变更审计（操作者 + 前后值）。
-- 每次 /api/admin/settings/:key PUT 成功写一行；before_json 为写入前 D1 里的值（首存为 NULL）。
-- actor 取自 JWT sub；单管理员下固定 "admin"，多用户（#5）落地后无需再改表结构。
-- 保留期由 Settings → System 的 auditLogRetentionDays 约束，写入时顺带清理过期行。
CREATE TABLE IF NOT EXISTS settings_audit (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  settings_key TEXT NOT NULL,
  actor        TEXT NOT NULL,
  before_json  TEXT,
  after_json   TEXT NOT NULL,
  changed_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_settings_audit_changed ON settings_audit(changed_at DESC, id DESC);

UPDATE app_meta SET value = '1.17.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
