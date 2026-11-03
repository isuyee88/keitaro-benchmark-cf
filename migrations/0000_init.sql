-- M1: 极简 app_meta（key/value 配置/版本记录表）
-- 仅用于让 migration 非空可验证 + health probe 有只读目标。
-- 业务表（offers/campaigns/...）从 migrations/00XX 起建。
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- 种子行：schema 版本，M1 骨架期固定 '0.1.0'
INSERT OR IGNORE INTO app_meta (key, value) VALUES ('schema_version', '0.1.0');