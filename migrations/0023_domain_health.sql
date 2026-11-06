-- 0023_domain_health.sql —— #50 Domains 健康监控字段（expand-only，自动通道可 apply）。
-- 参考站语义（tmp/parity-keitaro walk-domains）：Status 检测 / Next check at / Error description。
-- 三个健康列由探测（cron 每小时落点 + 手动 POST :id/check）写入，不由对象编辑器写——
-- 不进 src/lib/entities.ts domainSchema（PUT 全量替换按 def.fields 白名单，健康列不被清空）。
ALTER TABLE domains ADD COLUMN check_status TEXT;      -- NULL 未探测 / 'ok' / 'fail'
ALTER TABLE domains ADD COLUMN last_checked_at TEXT;   -- 探测完成时刻（strftime 格式）
ALTER TABLE domains ADD COLUMN error_note TEXT;        -- fail 时错误摘要（≤500）

UPDATE app_meta SET value = '1.21.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
