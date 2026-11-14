-- 0047_source_s2s_statuses.sql —— #295：Traffic Source S2S postback 的 Send only statuses。
-- Keitaro 对标：Source 级 postback 支持「只发指定状态」多选；campaign.s2s_postbacks 行级
-- statuses（#72）只覆盖 campaign 优先级命中后的路径，降级到 source 的转化此前无法过滤。
-- expand-only：纯 ALTER ADD COLUMN，无 RENAME/DROP，CI 自动通道可 apply。
-- 存 JSON 数组字符串（如 ["sale","lead"]）；NULL/空 = 全发（与 #72 行级语义一致）。
-- 合法性由 sourceSchema 校验（7 项枚举、≤7 项）；运行时对绕过 schema 的脏值
-- 回退全发（保持旧行为，论证见 postback-outbound.ts parseSourceStatuses）。
ALTER TABLE sources ADD COLUMN s2s_postback_statuses TEXT;
