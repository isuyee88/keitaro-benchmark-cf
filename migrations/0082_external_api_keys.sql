-- 0082_external_api_keys.sql —— 对外只读 REST API 密钥（D6 F4，#1192）。
-- expand-only：只加表/索引，不改不删既有对象与索引。
-- 安全纪律（#1192）：
--   - 密钥只存 SHA-256 哈希（key_hash），不存明文；伪列 key_prefix 仅供列表展示，不可用于鉴权。
--   - 只开放最小只读 scope：read:overview（CHECK 硬约束，fail-closed）。
--   - 撤销为软撤销（revoked_at），不物理删除，保留审计。
--
-- 命名说明：外部客户端密钥独立于管理端用户密钥（users 特性占用的 user_api_keys 表，
-- 见 src/lib/users.ts），故用 external_api_keys 避免与既有/在途迁移冲突。
CREATE TABLE IF NOT EXISTS external_api_keys (
  id          TEXT PRIMARY KEY,             -- 内部 UUID
  name        TEXT NOT NULL,
  scope       TEXT NOT NULL DEFAULT 'read:overview'
              CHECK (scope IN ('read:overview')),
  key_hash    TEXT NOT NULL UNIQUE CHECK (
    length(key_hash) = 64 AND key_hash NOT GLOB '*[^0-9a-f]*'
  ),                                        -- SHA-256(token) 十六进制；永远是哈希，绝无明文
  key_prefix  TEXT NOT NULL,                -- 仅展示用前缀（trk_live_…），非密钥
  created_by  TEXT NOT NULL,                -- 创建者 admin 用户名（JWT claims.sub）
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at TEXT,
  expires_at  TEXT,                         -- 可选过期（NULL=不过期）
  revoked_at  TEXT                          -- 软撤销时间（NULL=未撤销）
);
CREATE INDEX IF NOT EXISTS idx_external_api_keys_created ON external_api_keys(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_external_api_keys_scope ON external_api_keys(scope);

UPDATE app_meta SET value = '1.68.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';