-- 0008_conversion_currency.sql —— M6.5 F5：转化币种与成本。
-- 旧行回填为 USD/0（DEFAULT 语义）；币种只做 ISO-4217 三字母大写校验，不做汇率换算。
-- 注意：ALTER TABLE ADD COLUMN 非幂等，依赖 wrangler d1 migrations 的已应用记录。
ALTER TABLE conversions ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
ALTER TABLE conversions ADD COLUMN cost REAL NOT NULL DEFAULT 0;

UPDATE app_meta
   SET value = '1.6.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';
