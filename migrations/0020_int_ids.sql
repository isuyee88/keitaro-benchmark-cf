-- 0020_int_ids.sql —— #60 对象主键 TEXT UUID → INTEGER 自增。
-- 2026-11-06 改写（用户裁决选项 2，issue #78 转 artificial 记录）：原方案 A（9 表 DROP 重建，
-- 数据重置）含禁改语句被 CI-5 expand-only 守卫拦截（run 42192709652 云上实证）——改写为
-- expand/contract 两段式，本文件 = expand 段（expand-only，自动通道可 apply）：
--   ① *_int 影子表（id INTEGER PRIMARY KEY AUTOINCREMENT，列集 = 原方案 A 终态，
--      campaigns_int 并含 0021 的三个 Code settings 列——换名后即为完整终态）
--   ② legacy_id 列 + 回填：原 TEXT UUID 主键存入 legacy_id 保址，INTEGER id 自增分配
--   ③ 旧表原样保留（应用继续读写旧表，直到 0022 收缩换名）
-- 收缩段 = 0022_int_ids_swap.sql（含 RENAME，按设计被守卫拦截，只走 runbook 人工 apply，
-- 见 ops/runbook/cicd.md §5）。prod 对象数据（MaxConv 同步 sources 191/networks 48 等）
-- 经回填 + 0022 引用重指向全量保留——严格优于原方案 A 的重置/悬空语义。
-- 兼容性注意：已 apply 过原 0020（DROP 版）的库（本地 dev 库、CI-4 期 preview 库）与本链
-- 不兼容，处置见 runbook cicd.md §5（preview 库已随本改写重建）。
-- 列集出处：0003 基础 + 0009/0010/0011/0013/0014/0016/0017/0018 各 ALTER 终态（逐列原文抄录）。
-- 引用列（default_offer_id/campaign_id/network_id/...）保持 TEXT——entities.ts idRef=z.string()
-- 锁定字符串链路；0022 收缩时经 legacy_id 映射统一重指向为整数字符串。
-- 不动表：clicks（点击只落 AE，无 D1 表）/conversions/click_stats_hourly/rollup_runs/app_settings/
-- app_meta（引用列由 0022 重指向）。

-- ============ ① 影子表（expand-only 建表；索引名加 _int 后缀避免与旧表索引名冲突） ============

CREATE TABLE IF NOT EXISTS offers_int (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_id     TEXT,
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
CREATE UNIQUE INDEX IF NOT EXISTS idx_offers_url_int ON offers_int(url);
CREATE INDEX IF NOT EXISTS idx_offers_name_int ON offers_int(name);
CREATE INDEX IF NOT EXISTS idx_offers_created_int ON offers_int(created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_offers_legacy_int ON offers_int(legacy_id);

CREATE TABLE IF NOT EXISTS campaigns_int (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_id           TEXT,
  name                TEXT NOT NULL,
  default_offer_id    TEXT,
  state               TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','inactive')),
  notes               TEXT,
  default_source_id   TEXT,
  blacklist           TEXT,
  whitelist           TEXT,
  list_mode           TEXT NOT NULL DEFAULT 'blacklist',
  block_redirect      TEXT,
  domain_id           TEXT,
  alias               TEXT,
  group_name          TEXT,
  flow_rotation       TEXT NOT NULL DEFAULT 'weighted',
  cost_model          TEXT NOT NULL DEFAULT 'cpc',
  cost                REAL NOT NULL DEFAULT 0,
  parameters          TEXT,
  s2s_postbacks       TEXT,
  -- 0021 的 Code settings 三列（换名后即为完整终态，避免收缩后再补列）
  send_se_referrer     INTEGER NOT NULL DEFAULT 0 CHECK (send_se_referrer IN (0,1)),
  use_title_as_keyword INTEGER NOT NULL DEFAULT 0 CHECK (use_title_as_keyword IN (0,1)),
  send_query_params    INTEGER NOT NULL DEFAULT 0 CHECK (send_query_params IN (0,1)),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at         TEXT
);
CREATE INDEX IF NOT EXISTS idx_campaigns_state_int ON campaigns_int(state);
CREATE INDEX IF NOT EXISTS idx_campaigns_created_int ON campaigns_int(created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_campaigns_legacy_int ON campaigns_int(legacy_id);

CREATE TABLE IF NOT EXISTS flows_int (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_id      TEXT,
  campaign_id    TEXT,
  name           TEXT NOT NULL,
  offer_id       TEXT,
  landing_id     TEXT,
  is_default     INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  state          TEXT NOT NULL DEFAULT 'active',
  filters        TEXT,
  weight         INTEGER NOT NULL DEFAULT 100,
  position       INTEGER NOT NULL DEFAULT 0,
  collect_clicks INTEGER NOT NULL DEFAULT 1,
  schema_type    TEXT NOT NULL DEFAULT 'redirect',
  monitoring     INTEGER NOT NULL DEFAULT 0,
  notes          TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_flows_campaign_int ON flows_int(campaign_id);
CREATE INDEX IF NOT EXISTS idx_flows_created_int ON flows_int(created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_flows_legacy_int ON flows_int(legacy_id);

CREATE TABLE IF NOT EXISTS landings_int (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_id   TEXT,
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
CREATE INDEX IF NOT EXISTS idx_landings_campaign_int ON landings_int(campaign_id);
CREATE INDEX IF NOT EXISTS idx_landings_created_int ON landings_int(created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_landings_legacy_int ON landings_int(legacy_id);

CREATE TABLE IF NOT EXISTS sources_int (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_id    TEXT,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL DEFAULT 'manual' CHECK (type IN ('manual','api','cost_pull')),
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  api_config   TEXT,                            -- 凭据引用（JSON 中的引用 id），不存明文 secret
  group_name   TEXT,
  template     TEXT,
  traffic_loss REAL NOT NULL DEFAULT 0,
  s2s_postback TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_sources_type_int ON sources_int(type);
CREATE INDEX IF NOT EXISTS idx_sources_created_int ON sources_int(created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sources_legacy_int ON sources_int(legacy_id);

CREATE TABLE IF NOT EXISTS networks_int (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_id        TEXT,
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
CREATE INDEX IF NOT EXISTS idx_networks_created_int ON networks_int(created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_networks_legacy_int ON networks_int(legacy_id);

CREATE TABLE IF NOT EXISTS domains_int (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_id       TEXT,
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
CREATE UNIQUE INDEX IF NOT EXISTS idx_domains_hostname_int ON domains_int(hostname);
CREATE INDEX IF NOT EXISTS idx_domains_created_int ON domains_int(created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_domains_legacy_int ON domains_int(legacy_id);

CREATE TABLE IF NOT EXISTS groups_int (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_id  TEXT,
  name       TEXT NOT NULL UNIQUE,
  notes      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_groups_created_int ON groups_int(created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_legacy_int ON groups_int(legacy_id);

CREATE TABLE IF NOT EXISTS exported_reports_int (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_id  TEXT,
  file_name  TEXT NOT NULL,
  format     TEXT NOT NULL DEFAULT 'csv',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  content    TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exported_reports_created_at_int ON exported_reports_int (created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_exported_reports_legacy_int ON exported_reports_int(legacy_id);

-- ============ ② 回填：UUID 存入 legacy_id 保址，INTEGER id 由 AUTOINCREMENT 顺序分配 ============
-- 幂等性由 d1_migrations ledger 保证（文件只 apply 一次）；ledger 外重复执行会撞
-- legacy_id UNIQUE 索引报错（预期防呆，宁失败不重复）。

INSERT INTO offers_int (legacy_id, name, url, currency, payout, status, notes, group_name, network_id,
  offer_type, redirect_type, settings, values_json, created_at, updated_at, archived_at)
SELECT id, name, url, currency, payout, status, notes, group_name, network_id,
  offer_type, redirect_type, settings, values_json, created_at, updated_at, archived_at FROM offers;

INSERT INTO campaigns_int (legacy_id, name, default_offer_id, state, notes, default_source_id, blacklist,
  whitelist, list_mode, block_redirect, domain_id, alias, group_name, flow_rotation, cost_model, cost,
  parameters, s2s_postbacks, send_se_referrer, use_title_as_keyword, send_query_params,
  created_at, updated_at, archived_at)
SELECT id, name, default_offer_id, state, notes, default_source_id, blacklist,
  whitelist, list_mode, block_redirect, domain_id, alias, group_name, flow_rotation, cost_model, cost,
  parameters, s2s_postbacks, 0, 0, 0,
  created_at, updated_at, archived_at FROM campaigns;

INSERT INTO flows_int (legacy_id, campaign_id, name, offer_id, landing_id, is_default, state, filters,
  weight, position, collect_clicks, schema_type, monitoring, notes, created_at, updated_at, archived_at)
SELECT id, campaign_id, name, offer_id, landing_id, is_default, state, filters,
  weight, position, collect_clicks, schema_type, monitoring, notes, created_at, updated_at, archived_at FROM flows;

INSERT INTO landings_int (legacy_id, campaign_id, name, html, type, group_name, folder,
  created_at, updated_at, archived_at)
SELECT id, campaign_id, name, html, type, group_name, folder, created_at, updated_at, archived_at FROM landings;

INSERT INTO sources_int (legacy_id, name, type, status, api_config, group_name, template, traffic_loss,
  s2s_postback, created_at, updated_at, archived_at)
SELECT id, name, type, status, api_config, group_name, template, traffic_loss,
  s2s_postback, created_at, updated_at, archived_at FROM sources;

INSERT INTO networks_int (legacy_id, name, status, notes, group_name, template, offer_parameters,
  postback_url, created_at, updated_at, archived_at)
SELECT id, name, status, notes, group_name, template, offer_parameters,
  postback_url, created_at, updated_at, archived_at FROM networks;

INSERT INTO domains_int (legacy_id, hostname, campaign_id, is_primary, group_name, status, crawlers,
  admin_dashboard, https_only, index_page, created_at, updated_at, archived_at)
SELECT id, hostname, campaign_id, is_primary, group_name, status, crawlers,
  admin_dashboard, https_only, index_page, created_at, updated_at, archived_at FROM domains;

INSERT INTO groups_int (legacy_id, name, notes, created_at, updated_at, archived_at)
SELECT id, name, notes, created_at, updated_at, archived_at FROM groups;

INSERT INTO exported_reports_int (legacy_id, file_name, format, size_bytes, content, created_at)
SELECT id, file_name, format, size_bytes, content, created_at FROM exported_reports;

-- ③ 旧表保留不动：应用与存量代码继续读写旧表，换名/引用重指向全部在 0022 收缩段完成。
-- schema_version 先行记录 expand 落位（1.18.0，与原 0020 语义一致；0022 收缩后再记 1.20.0）。
UPDATE app_meta SET value = '1.18.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
