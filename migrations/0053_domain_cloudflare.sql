-- 0053_domain_cloudflare.sql —— #147/#303 Domains：Cloudflare 附挂状态机列（expand-only）。
-- 语义：Domain「external 登记」≠「Cloudflare attached」。本组列记录附挂生命周期，由
-- domain-orchestration（src/lib/domain-orchestration.ts）写入，不进 domainSchema 白名单
-- （PUT 全量替换不触碰，与 0023 domain_health 健康三列同款约定）。
--   cf_status    external|attaching|attached|detaching|detached|error（default external）
--   cf_zone_id   附挂成功时所在的 CF Zone id（运行时校验误挂/漂移用）
--   cf_domain_id CF 自定义域名标识（清理/去重复引用；WRR 不当作授权凭据）
--   cf_err_note  最近一次失败摘要（≤500，给 UI/审计）
--   cf_attached_at / cf_updated_at  附挂状态时间戳（strftime 风格）
ALTER TABLE domains ADD COLUMN cf_status TEXT NOT NULL DEFAULT 'external';
ALTER TABLE domains ADD COLUMN cf_zone_id TEXT;
ALTER TABLE domains ADD COLUMN cf_domain_id TEXT;
ALTER TABLE domains ADD COLUMN cf_err_note TEXT;
ALTER TABLE domains ADD COLUMN cf_attached_at TEXT;
ALTER TABLE domains ADD COLUMN cf_updated_at TEXT;