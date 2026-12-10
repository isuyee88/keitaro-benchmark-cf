-- 0081_fx_rates_and_tid_scope.sql —— 多币种汇率表 fx_rates 与 tid 作用域化（#1188 F2/F3）。
-- expand-only：只加表、列、索引，不改不删既有对象与索引。
CREATE TABLE IF NOT EXISTS fx_rates (
  base_currency TEXT NOT NULL,
  quote_currency TEXT NOT NULL,
  rate REAL NOT NULL CHECK (rate > 0),
  source TEXT NOT NULL DEFAULT 'manual',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (base_currency, quote_currency)
);

ALTER TABLE conversions ADD COLUMN account_currency TEXT;
ALTER TABLE conversions ADD COLUMN revenue_account REAL;
ALTER TABLE conversions ADD COLUMN payout_account REAL;
ALTER TABLE conversions ADD COLUMN network_scope TEXT;

CREATE INDEX IF NOT EXISTS idx_conversions_network_scope_cid ON conversions(network_scope, conversion_id);

UPDATE app_meta SET value = '1.67.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
