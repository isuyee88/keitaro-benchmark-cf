-- 0027_flow_action.sql —— #104-S3 Flow Action（issue #134）。
-- expand-only：纯加列，无 RENAME/DROP，CI 自动通道可 apply。
-- Keitaro streams.html「Schema：Action」：flow 命中后不跳 offer，按 action_type 呈现：
--   show_text / show_html → 写 AE + 200 返回 payload（内容型 action）
--   show_404              → 404（不写 AE，与现有 404 不计数口径一致）
--   do_nothing            → 200 空体（不写 AE、不跳转）
-- 与存量死列 schema_type 不冲突（不动它，语义收编留 #108）。

ALTER TABLE flows ADD COLUMN action_type TEXT;
ALTER TABLE flows ADD COLUMN action_payload TEXT;

UPDATE app_meta SET value = '1.25.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
