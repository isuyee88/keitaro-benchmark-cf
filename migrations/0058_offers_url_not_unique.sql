-- 0058_offers_url_not_unique.sql
-- #148 产品定案（用户 2026-11-18 批准）：允许「相同 URL 的独立 Offer」。
-- 语义：offers.url 从全局唯一业务键改为目标地址；新 Offer 用新 ID、名称后缀 "(copy)"、原样 URL。
-- 归档行不再独占 URL；原件归档后副本仍可恢复。新建/编辑/复制/归档恢复统一遵循同 URL 规则。
-- 本迁移仅删除唯一索引（非破坏性 DDL，不删数据、不改任何行）。
DROP INDEX IF EXISTS idx_offers_url_int;

UPDATE app_meta
SET value = '1.34.0',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE key = 'schema_version';