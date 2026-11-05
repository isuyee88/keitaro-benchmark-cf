-- 0020_int_ids.sql —— #60 对象主键 TEXT UUID → INTEGER 自增。
-- 方案 A（用户裁决）：重置重建——9 张对象表 DROP + CREATE 为 id INTEGER PRIMARY KEY AUTOINCREMENT。
-- 列集 = 0003 基础 + 0009/0010/0011/0013/0014/0016/0017/0018 各 ALTER 的最终合集（逐列原文抄录）；
-- 引用列（default_offer_id/campaign_id/network_id/...）保持 TEXT——entities.ts idRef=z.string()
-- 锁定字符串链路，SQLite TEXT affinity 对数字字符串兼容，JOIN 时按亲和规则自动换算。
-- 0003 起即不声明 REFERENCES 约束（D1 不强制外键，逻辑关系由 API/zod 校验），DROP 顺序无关。
-- 数据处置：方案 A 重置重建（本地 dev 已授权；远程执行前须 d1 export 备份 + runbook 入口）。
-- 0018 的存量 group_name 收编 INSERT 不搬运：重置后无存量，Groups 由 UI 重建。
-- 不动表：clicks/conversions/click_stats_hourly/rollup_runs/app_settings/app_meta（引用悬空为
-- 方案 A 预期行为；点击侧对缺失 campaign 配置 fail-open）。

DROP TABLE IF EXISTS offers;
DROP TABLE IF EXISTS campaigns;
DROP TABLE IF EXISTS flows;
DROP TABLE IF EXISTS landings;
DROP TABLE IF EXISTS sources;
DROP TABLE IF EXISTS networks;
DROP TABLE IF EXISTS domains;
DROP TABLE IF EXISTS groups;
DROP TABLE IF EXISTS exported_reports;

CREATE TABLE offers (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  url           TEXT NOT NULL,
  currency      TEXT NOT NULL DEFAULT 'USD',
  payout        REAL NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  notes         TEXT,
  group_name    TEXT,
  network_id    TEXT,
  offer_type    TEXT NOT NULL DEFAULT 'local',
  redirect_type TEXT NOT NULL DEFAULT '302',
  settings      TEXT,
  values_json   TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at   TEXT
);
CREATE UNIQUE INDEX idx_offers_url ON offers(url);
CREATE INDEX idx_offers_name ON offers(name);
CREATE INDEX idx_offers_created ON offers(created_at DESC, id DESC);

CREATE TABLE campaigns (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL,
  default_offer_id  TEXT,
  state             TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','inactive')),
  notes             TEXT,
  default_source_id TEXT,
  blacklist         TEXT,
  whitelist         TEXT,
  list_mode         TEXT NOT NULL DEFAULT 'blacklist',
  block_redirect    TEXT,
  domain_id         TEXT,
  alias             TEXT,
  group_name        TEXT,
  flow_rotation     TEXT NOT NULL DEFAULT 'weighted',
  cost_model        TEXT NOT NULL DEFAULT 'cpc',
  cost              REAL NOT NULL DEFAULT 0,
  parameters        TEXT,
  s2s_postbacks     TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at       TEXT
);
CREATE INDEX idx_campaigns_state ON campaigns(state);
CREATE INDEX idx_campaigns_created ON campaigns(created_at DESC, id DESC);

CREATE TABLE flows (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id   TEXT,
  name          TEXT NOT NULL,
  offer_id      TEXT,
  landing_id    TEXT,
  is_default    INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  state         TEXT NOT NULL DEFAULT 'active',
  filters       TEXT,
  weight        INTEGER NOT NULL DEFAULT 100,
  position      INTEGER NOT NULL DEFAULT 0,
  collect_clicks INTEGER NOT NULL DEFAULT 1,
  schema_type   TEXT NOT NULL DEFAULT 'redirect',
  monitoring    INTEGER NOT NULL DEFAULT 0,
  notes         TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at   TEXT
);
CREATE INDEX idx_flows_campaign ON flows(campaign_id);
CREATE INDEX idx_flows_created ON flows(created_at DESC, id DESC);

CREATE TABLE landings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id TEXT,
  name        TEXT NOT NULL,
  html        TEXT,
  type        TEXT NOT NULL DEFAULT 'local' CHECK (type IN ('local','redirect','preload','action')),
  group_name  TEXT,
  folder      TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at TEXT
);
CREATE INDEX idx_landings_campaign ON landings(campaign_id);
CREATE INDEX idx_landings_created ON landings(created_at DESC, id DESC);

CREATE TABLE sources (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  type          TEXT NOT NULL DEFAULT 'manual' CHECK (type IN ('manual','api','cost_pull')),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  api_config    TEXT,                            -- 凭据引用（JSON 中的引用 id），不存明文 secret
  group_name    TEXT,
  template      TEXT,
  traffic_loss  REAL NOT NULL DEFAULT 0,
  s2s_postback  TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at   TEXT
);
CREATE INDEX idx_sources_type ON sources(type);
CREATE INDEX idx_sources_created ON sources(created_at DESC, id DESC);

CREATE TABLE networks (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  notes            TEXT,
  group_name       TEXT,
  template         TEXT,
  offer_parameters TEXT,
  postback_url     TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at      TEXT
);
CREATE INDEX idx_networks_created ON networks(created_at DESC, id DESC);

CREATE TABLE domains (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  hostname        TEXT NOT NULL,
  campaign_id     TEXT,
  is_primary      INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  group_name      TEXT,
  status          TEXT NOT NULL DEFAULT 'active',
  crawlers        INTEGER NOT NULL DEFAULT 1,
  admin_dashboard INTEGER NOT NULL DEFAULT 0,
  https_only      INTEGER NOT NULL DEFAULT 1,
  index_page      TEXT NOT NULL DEFAULT 'disabled',
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at     TEXT
);
CREATE UNIQUE INDEX idx_domains_hostname ON domains(hostname);
CREATE INDEX idx_domains_created ON domains(created_at DESC, id DESC);

CREATE TABLE groups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE,
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at TEXT
);
CREATE INDEX idx_groups_created ON groups(created_at DESC, id DESC);

CREATE TABLE exported_reports (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name  TEXT NOT NULL,
  format     TEXT NOT NULL DEFAULT 'csv',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  content    TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_exported_reports_created_at ON exported_reports (created_at DESC);

UPDATE app_meta SET value = '1.18.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
