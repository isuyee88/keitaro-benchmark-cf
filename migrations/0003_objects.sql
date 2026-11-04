-- M4b: 对象表（offers/campaigns/flows/landings/sources/networks/domains）。
-- 字段契约 = docs/db-plan.md §3.2–3.6 + §3.9（networks/domains 为 G4 补表）。
-- 全部 IF NOT EXISTS 幂等；业务主键由 API 生成（UUID），时间统一 TEXT ISO8601 UTC。
-- 注：不声明 REFERENCES 约束——D1 默认不强制外键，逻辑关系由 API/zod 校验；
--     避免 migration 顺序与删改时的级联耦合（此取舍记录在 db-plan §3.9）。
CREATE TABLE IF NOT EXISTS offers (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  url        TEXT NOT NULL,
  currency   TEXT NOT NULL DEFAULT 'USD',
  payout     REAL NOT NULL DEFAULT 0,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  notes      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_offers_url ON offers(url);
CREATE INDEX IF NOT EXISTS idx_offers_name ON offers(name);

CREATE TABLE IF NOT EXISTS campaigns (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  default_offer_id TEXT,
  state            TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','inactive')),
  notes            TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_campaigns_state ON campaigns(state);

CREATE TABLE IF NOT EXISTS flows (
  id          TEXT PRIMARY KEY,
  campaign_id TEXT,
  name        TEXT NOT NULL,
  offer_id    TEXT,
  landing_id  TEXT,
  is_default  INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_flows_campaign ON flows(campaign_id);

CREATE TABLE IF NOT EXISTS landings (
  id          TEXT PRIMARY KEY,
  campaign_id TEXT,
  name        TEXT NOT NULL,
  html        TEXT,
  type        TEXT NOT NULL DEFAULT 'local' CHECK (type IN ('local','redirect','preload','action')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_landings_campaign ON landings(campaign_id);

CREATE TABLE IF NOT EXISTS sources (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  type       TEXT NOT NULL DEFAULT 'manual' CHECK (type IN ('manual','api','cost_pull')),
  api_config TEXT,                            -- 凭据引用（JSON 中的引用 id），不存明文 secret
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sources_type ON sources(type);

CREATE TABLE IF NOT EXISTS networks (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  notes      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS domains (
  id          TEXT PRIMARY KEY,
  hostname    TEXT NOT NULL,
  campaign_id TEXT,
  is_primary  INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_domains_hostname ON domains(hostname);

UPDATE app_meta
   SET value = '1.2.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';
