-- 0059_domain_metadata.sql —— #436 Domains：Registrar/DNS/SSL/代理/错误/下一次检查列（expand-only）。
-- 语义（对照 Keitaro /domains 可选列 ssl_redirect/is_ssl/admin_dashboard/registrar/
--   dns_provider/cloudflare_proxy/error_description/error_solution/next_check_at）：
--   registrar  域名注册商（无 WHOIS 通道时保持 NULL，UI 显示“未探测”）
--   dns_provider DNS 服务商。探测确认经 Cloudflare 代理时写 'Cloudflare'，否则 NULL（未探测）
--   ssl_redirect   http→https 跳转是否观察到（0/1；NULL=未探测）
--   is_ssl         HTTPS 是否可达（0/1；NULL=未探测）
--   cloudflare_proxy 响应是否带 Cloudflare 特征（server/cf-ray；0/1；NULL=未探测）
--   error_status  探测失败类别（DNS|HTTP；成功探测写 NULL）
--   error_solution 失败处置文案（Keitaro error_solution；成功探测写 NULL）
--   next_check_at 下一次计划检查时间（ISO；未探测为 NULL）
-- 本组列只由 domain-check 探测写入，不进 domainSchema 白名单（PUT 全量替换不触碰，
-- 与 0023_domain_health / 0053_domain_cloudflare 同款约定）。
ALTER TABLE domains ADD COLUMN registrar TEXT;
ALTER TABLE domains ADD COLUMN dns_provider TEXT;
ALTER TABLE domains ADD COLUMN ssl_redirect INTEGER;
ALTER TABLE domains ADD COLUMN is_ssl INTEGER;
ALTER TABLE domains ADD COLUMN cloudflare_proxy INTEGER;
ALTER TABLE domains ADD COLUMN error_status TEXT;
ALTER TABLE domains ADD COLUMN error_solution TEXT;
ALTER TABLE domains ADD COLUMN next_check_at TEXT;

UPDATE app_meta
SET value = '1.35.0',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'schema_version';