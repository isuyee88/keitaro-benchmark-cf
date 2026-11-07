-- 0030_flow_offer_selection.sql —— #138 offer_selection 落列（Keitaro StreamObject）。
-- 纯 ADD COLUMN（expand-only，CI 守卫直过，0029 同款）。
-- 批次 2 设计修正（docs/168-batch2-hotpath-plan.md）：filter 间 OR 已由 filters.__mode 承载
-- （引擎 flowMatches 已消费，字段名差异不构成 gap）→ 不落列；per-row IS/IS NOT 走 filters JSON
-- __negate 平行键 → 不落列。本迁移仅 offer_selection 一列。
-- 引擎消费（after_click 延迟选 offer 的出站接线）挂 #108 PR-2 输出层；本列先铺存储+zod+编辑器。

ALTER TABLE flows ADD COLUMN offer_selection TEXT NOT NULL DEFAULT 'before_click'
  CHECK (offer_selection IN ('before_click', 'after_click'));

UPDATE app_meta SET value = '1.28.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
