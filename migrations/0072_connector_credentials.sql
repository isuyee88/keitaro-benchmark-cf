-- 0072_connector_credentials.sql —— Traffic Source / Affiliate Network 加密 API 凭证表（AES-256-GCM）。
-- expand-only：独立存储加密凭证，与实体列表查询解耦，常规列表查询永不触碰密文。
CREATE TABLE IF NOT EXISTS connector_credentials (
  entity_type TEXT NOT NULL CHECK (entity_type IN ('source', 'network')),
  entity_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT '',
  ciphertext TEXT NOT NULL,
  hint TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (entity_type, entity_id)
);
