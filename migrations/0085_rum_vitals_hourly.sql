-- 0085_rum_vitals_hourly.sql —— Cloudflare Web Analytics (RUM) 与 Phase 2 着陆页探针小时级物化表。
-- expand-only：只加表与索引并更新 app_meta.schema_version，不改不删既有对象。

CREATE TABLE IF NOT EXISTS rum_vitals_hourly (
  hour_utc TEXT NOT NULL,
  source_kind TEXT NOT NULL DEFAULT 'cf_rum',
  request_host TEXT NOT NULL,
  request_path TEXT NOT NULL DEFAULT '',
  campaign_id TEXT NOT NULL DEFAULT '',
  landing_id TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  browser TEXT NOT NULL DEFAULT '',
  samples INTEGER NOT NULL DEFAULT 0,
  ttfb_p50_ms INTEGER,
  ttfb_p75_ms INTEGER,
  lcp_p75_ms INTEGER,
  cls_p75 REAL,
  inp_p75_ms INTEGER,
  fcp_p75_ms INTEGER,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (hour_utc, source_kind, request_host, request_path, country, device, browser)
);

CREATE INDEX IF NOT EXISTS idx_rum_vitals_hour_campaign
  ON rum_vitals_hourly (hour_utc, campaign_id) WHERE campaign_id != '';

CREATE INDEX IF NOT EXISTS idx_rum_vitals_hour_landing
  ON rum_vitals_hourly (hour_utc, landing_id) WHERE landing_id != '';

CREATE INDEX IF NOT EXISTS idx_rum_vitals_hour_host
  ON rum_vitals_hourly (hour_utc, request_host);

UPDATE app_meta SET value = '1.71.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
