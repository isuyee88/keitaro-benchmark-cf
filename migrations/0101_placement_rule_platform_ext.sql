-- 0101_placement_rule_platform_ext.sql —— 解除 placement_stop_loss_rules.platform 旧 CHECK 约束对新平台（oddbytes / trillion 等）的阻断（expand-only）。
-- 背景：0095 定义了 CHECK (platform IN ('', 'taboola', 'outbrain', 'meta', 'custom'))，PR #1945 扩展了 oddbytes / trillion，
--   导致保存规则时触发 D1 SQLITE_CONSTRAINT_CHECK 500；expand-only 守卫禁止重建/改名旧表，
--   因此新增无枚举硬编码限制的 platform_ext 列承载完整平台标识（应用层 Zod 按 shared/ad-platforms.ts 校验），
--   旧 platform 列对遗留 5 值继续双写、对新平台写 'custom' 以兼容旧约束与回滚。
ALTER TABLE placement_stop_loss_rules ADD COLUMN platform_ext TEXT;
