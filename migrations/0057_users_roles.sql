-- 0057_users_roles.sql —— #70 多用户与对象级权限（expand-only 新增表，不改既有表/行）。
-- 账号：username 唯一；password_hash 为 PBKDF2(SHA-256) 文本
--   `pbkdf2$<iterations>$<saltB64>$<hashB64>`（WebCrypto，见 src/lib/users.ts）。
-- role：member（只读/受对象权限约束）/ administrator（全读写；等同旧单管理员）。
-- permissions：JSON { "<object>": ["read","write"], ... }；member 仅可访问被授予的对象。
-- 向后兼容：users 为空时登录回退到 ADMIN_USERNAME/ADMIN_PASSWORD 环境凭据（旧单管理员）。
-- IF NOT EXISTS：远端模拟生产库曾在未登记状态下建过同定义 users 表（docs/0057-users-reconcile-plan-2026-11-23.md），
-- 幂等化后重放安全；同定义既有表由 expand-only 守卫比对放行。
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'administrator')),
  permissions   TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  archived_at   TEXT
);

UPDATE app_meta
SET value = '1.33.0',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'schema_version';
