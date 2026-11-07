-- 0026_flow_direct_url.sql —— #104-S2 Flow Direct URL（issue #133）。
-- expand-only：纯加列，无 RENAME/DROP，CI 自动通道可 apply。
-- Keitaro streams.html「Schema：Direct Redirect」：flow 直接 302 固定 URL（带 token），
-- 完全取代 offer 决策；与多行 rows 互斥（admin 写入层拦截）。

ALTER TABLE flows ADD COLUMN direct_url TEXT;

UPDATE app_meta SET value = '1.24.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
