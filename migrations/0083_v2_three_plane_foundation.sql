-- 0083_v2_three_plane_foundation.sql —— V2 三平面最小契约基础表（Phase 1）。
-- expand-only：只加表/列/索引并更新 app_meta.schema_version，不改不删既有对象（external_api_keys、conversions 等保持 100% 兼容）。

-- 1. 服务间多作用域 API 密钥表（与既有只读 external_api_keys 并存，向后兼容）。
CREATE TABLE IF NOT EXISTS service_api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'read:overview'
    CHECK (scope IN ('read:overview','agent:read','agent:operate','agent:delete','emdash:bridge')),
  key_hash TEXT NOT NULL UNIQUE CHECK (
    length(key_hash) = 64 AND key_hash NOT GLOB '*[^0-9a-f]*'
  ),
  key_prefix TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at TEXT,
  expires_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_service_api_keys_created ON service_api_keys(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_service_api_keys_scope ON service_api_keys(scope);

-- 2. 外部平台对象绑定映射表（支持多账号隔离）。
CREATE TABLE IF NOT EXISTS external_bindings (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL DEFAULT '',
  entity_type TEXT NOT NULL CHECK (entity_type IN ('campaign','offer','source','network','zone','landing')),
  external_id TEXT NOT NULL,
  internal_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(platform, account_id, entity_type, external_id)
);
CREATE INDEX IF NOT EXISTS idx_external_bindings_internal ON external_bindings(entity_type, internal_id);

-- 3. 实体变更审计版本表。
CREATE TABLE IF NOT EXISTS entity_revisions (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  actor_trace TEXT NOT NULL,
  idempotency_key TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_entity_revisions_entity ON entity_revisions(entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_entity_revisions_actor ON entity_revisions(actor_trace, created_at DESC);

-- 4. API 写操作幂等键缓存表。
CREATE TABLE IF NOT EXISTS api_idempotency_keys (
  key TEXT PRIMARY KEY,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  revision_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_idempotency_keys_expires ON api_idempotency_keys(expires_at);

-- 5. zone_conv_hourly 扩展 account_id 列与复合索引（expand-only）。
ALTER TABLE zone_conv_hourly ADD COLUMN account_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_zone_conv_hourly_account_campaign_hour
  ON zone_conv_hourly(account_id, campaign_id, hour_utc DESC);

-- 6. 多账号隔离的 zone 小时物化表（同一 campaign_id+zone_id 跨 platform/account_id 互不冲突）。
CREATE TABLE IF NOT EXISTS zone_account_conv_hourly (
  hour_utc TEXT NOT NULL,
  platform TEXT NOT NULL,
  account_id TEXT NOT NULL DEFAULT '',
  campaign_id TEXT NOT NULL,
  source_id TEXT NOT NULL DEFAULT '',
  zone_id TEXT NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  conversions INTEGER NOT NULL DEFAULT 0,
  spend REAL NOT NULL DEFAULT 0,
  revenue REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (hour_utc, platform, account_id, campaign_id, zone_id)
);
CREATE INDEX IF NOT EXISTS idx_zone_account_conv_hourly_campaign_hour
  ON zone_account_conv_hourly(campaign_id, hour_utc DESC);

UPDATE app_meta SET value = '1.69.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
