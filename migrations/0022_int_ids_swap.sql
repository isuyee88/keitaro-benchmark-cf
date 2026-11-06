-- 0022_int_ids_swap.sql —— #60/#78 int-ids 收缩段（contract phase，0020 expand 段的后续）。
-- ⚠️ 本文件含 RENAME/UPDATE 重指向——CI-5 expand-only 守卫按设计拦截（RENAME 命中 → deploy
-- 中止转人工），**只可 runbook 人工 apply**（ops/runbook/cicd.md §5）：
--   1) wrangler d1 export 备份先行；2) 人工审阅本文件；3) wrangler d1 migrations apply --remote
-- 前置状态（canonical）：活表 = 0003 系 TEXT 主键旧表 + 0020 已建 *_int 影子表（含回填）。
-- 已 apply 过原 0020（DROP 版）的库不兼容——处置见 runbook cicd.md §5。
--
-- 动作：
--   ① 9 张对象表换名：旧表 → *_legacy（保留数据，永不自动 DROP）；*_int → 正名（INTEGER 主键上岗）
--   ② 引用重指向：对象间引用 + conversions/conversion_attribution/click_stats_hourly 的对象引用列
--      经 legacy_id 映射改写为整数字符串——**保留归因链路**（严格优于原方案 A 的悬空语义）。
--      无映射命中的引用（悬空）原值保留不置 NULL（EXISTS 守卫）。
--   ③ schema_version → 1.20.0
-- 换名后活表索引名保持 *_int 后缀（功能等价，名称化妆品级别，不为改名增加 DROP INDEX 风险面）。

-- ============ ① 换名（顺序：先让出正名，再让 _int 上岗） ============
ALTER TABLE offers RENAME TO offers_legacy;
ALTER TABLE offers_int RENAME TO offers;

ALTER TABLE campaigns RENAME TO campaigns_legacy;
ALTER TABLE campaigns_int RENAME TO campaigns;

ALTER TABLE flows RENAME TO flows_legacy;
ALTER TABLE flows_int RENAME TO flows;

ALTER TABLE landings RENAME TO landings_legacy;
ALTER TABLE landings_int RENAME TO landings;

ALTER TABLE sources RENAME TO sources_legacy;
ALTER TABLE sources_int RENAME TO sources;

ALTER TABLE networks RENAME TO networks_legacy;
ALTER TABLE networks_int RENAME TO networks;

ALTER TABLE domains RENAME TO domains_legacy;
ALTER TABLE domains_int RENAME TO domains;

ALTER TABLE groups RENAME TO groups_legacy;
ALTER TABLE groups_int RENAME TO groups;

ALTER TABLE exported_reports RENAME TO exported_reports_legacy;
ALTER TABLE exported_reports_int RENAME TO exported_reports;

-- ============ ② 引用重指向（legacy_id 映射 → 整数字符串；悬空原值保留） ============

UPDATE campaigns SET default_offer_id = (SELECT CAST(o.id AS TEXT) FROM offers o WHERE o.legacy_id = campaigns.default_offer_id)
WHERE default_offer_id IS NOT NULL AND EXISTS (SELECT 1 FROM offers o WHERE o.legacy_id = campaigns.default_offer_id);
UPDATE campaigns SET default_source_id = (SELECT CAST(s.id AS TEXT) FROM sources s WHERE s.legacy_id = campaigns.default_source_id)
WHERE default_source_id IS NOT NULL AND EXISTS (SELECT 1 FROM sources s WHERE s.legacy_id = campaigns.default_source_id);
UPDATE campaigns SET domain_id = (SELECT CAST(d.id AS TEXT) FROM domains d WHERE d.legacy_id = campaigns.domain_id)
WHERE domain_id IS NOT NULL AND EXISTS (SELECT 1 FROM domains d WHERE d.legacy_id = campaigns.domain_id);

UPDATE flows SET campaign_id = (SELECT CAST(c.id AS TEXT) FROM campaigns c WHERE c.legacy_id = flows.campaign_id)
WHERE campaign_id IS NOT NULL AND EXISTS (SELECT 1 FROM campaigns c WHERE c.legacy_id = flows.campaign_id);
UPDATE flows SET offer_id = (SELECT CAST(o.id AS TEXT) FROM offers o WHERE o.legacy_id = flows.offer_id)
WHERE offer_id IS NOT NULL AND EXISTS (SELECT 1 FROM offers o WHERE o.legacy_id = flows.offer_id);
UPDATE flows SET landing_id = (SELECT CAST(l.id AS TEXT) FROM landings l WHERE l.legacy_id = flows.landing_id)
WHERE landing_id IS NOT NULL AND EXISTS (SELECT 1 FROM landings l WHERE l.legacy_id = flows.landing_id);

UPDATE landings SET campaign_id = (SELECT CAST(c.id AS TEXT) FROM campaigns c WHERE c.legacy_id = landings.campaign_id)
WHERE campaign_id IS NOT NULL AND EXISTS (SELECT 1 FROM campaigns c WHERE c.legacy_id = landings.campaign_id);

UPDATE domains SET campaign_id = (SELECT CAST(c.id AS TEXT) FROM campaigns c WHERE c.legacy_id = domains.campaign_id)
WHERE campaign_id IS NOT NULL AND EXISTS (SELECT 1 FROM campaigns c WHERE c.legacy_id = domains.campaign_id);

UPDATE offers SET network_id = (SELECT CAST(n.id AS TEXT) FROM networks n WHERE n.legacy_id = offers.network_id)
WHERE network_id IS NOT NULL AND EXISTS (SELECT 1 FROM networks n WHERE n.legacy_id = offers.network_id);

UPDATE conversions SET campaign_id = (SELECT CAST(c.id AS TEXT) FROM campaigns c WHERE c.legacy_id = conversions.campaign_id)
WHERE campaign_id IS NOT NULL AND EXISTS (SELECT 1 FROM campaigns c WHERE c.legacy_id = conversions.campaign_id);
UPDATE conversions SET offer_id = (SELECT CAST(o.id AS TEXT) FROM offers o WHERE o.legacy_id = conversions.offer_id)
WHERE offer_id IS NOT NULL AND EXISTS (SELECT 1 FROM offers o WHERE o.legacy_id = conversions.offer_id);
UPDATE conversions SET flow_id = (SELECT CAST(f.id AS TEXT) FROM flows f WHERE f.legacy_id = conversions.flow_id)
WHERE flow_id IS NOT NULL AND EXISTS (SELECT 1 FROM flows f WHERE f.legacy_id = conversions.flow_id);
UPDATE conversions SET landing_id = (SELECT CAST(l.id AS TEXT) FROM landings l WHERE l.legacy_id = conversions.landing_id)
WHERE landing_id IS NOT NULL AND EXISTS (SELECT 1 FROM landings l WHERE l.legacy_id = conversions.landing_id);
UPDATE conversions SET source_id = (SELECT CAST(s.id AS TEXT) FROM sources s WHERE s.legacy_id = conversions.source_id)
WHERE source_id IS NOT NULL AND EXISTS (SELECT 1 FROM sources s WHERE s.legacy_id = conversions.source_id);

UPDATE conversion_attribution SET campaign_id = (SELECT CAST(c.id AS TEXT) FROM campaigns c WHERE c.legacy_id = conversion_attribution.campaign_id)
WHERE campaign_id IS NOT NULL AND EXISTS (SELECT 1 FROM campaigns c WHERE c.legacy_id = conversion_attribution.campaign_id);
UPDATE conversion_attribution SET offer_id = (SELECT CAST(o.id AS TEXT) FROM offers o WHERE o.legacy_id = conversion_attribution.offer_id)
WHERE offer_id IS NOT NULL AND EXISTS (SELECT 1 FROM offers o WHERE o.legacy_id = conversion_attribution.offer_id);
UPDATE conversion_attribution SET flow_id = (SELECT CAST(f.id AS TEXT) FROM flows f WHERE f.legacy_id = conversion_attribution.flow_id)
WHERE flow_id IS NOT NULL AND EXISTS (SELECT 1 FROM flows f WHERE f.legacy_id = conversion_attribution.flow_id);
UPDATE conversion_attribution SET landing_id = (SELECT CAST(l.id AS TEXT) FROM landings l WHERE l.legacy_id = conversion_attribution.landing_id)
WHERE landing_id IS NOT NULL AND EXISTS (SELECT 1 FROM landings l WHERE l.legacy_id = conversion_attribution.landing_id);
UPDATE conversion_attribution SET source_id = (SELECT CAST(s.id AS TEXT) FROM sources s WHERE s.legacy_id = conversion_attribution.source_id)
WHERE source_id IS NOT NULL AND EXISTS (SELECT 1 FROM sources s WHERE s.legacy_id = conversion_attribution.source_id);

UPDATE click_stats_hourly SET campaign_id = (SELECT CAST(c.id AS TEXT) FROM campaigns c WHERE c.legacy_id = click_stats_hourly.campaign_id)
WHERE campaign_id != '' AND EXISTS (SELECT 1 FROM campaigns c WHERE c.legacy_id = click_stats_hourly.campaign_id);
UPDATE click_stats_hourly SET offer_id = (SELECT CAST(o.id AS TEXT) FROM offers o WHERE o.legacy_id = click_stats_hourly.offer_id)
WHERE offer_id != '' AND EXISTS (SELECT 1 FROM offers o WHERE o.legacy_id = click_stats_hourly.offer_id);
UPDATE click_stats_hourly SET flow_id = (SELECT CAST(f.id AS TEXT) FROM flows f WHERE f.legacy_id = click_stats_hourly.flow_id)
WHERE flow_id != '' AND EXISTS (SELECT 1 FROM flows f WHERE f.legacy_id = click_stats_hourly.flow_id);
UPDATE click_stats_hourly SET landing_id = (SELECT CAST(l.id AS TEXT) FROM landings l WHERE l.legacy_id = click_stats_hourly.landing_id)
WHERE landing_id != '' AND EXISTS (SELECT 1 FROM landings l WHERE l.legacy_id = click_stats_hourly.landing_id);
UPDATE click_stats_hourly SET source_id = (SELECT CAST(s.id AS TEXT) FROM sources s WHERE s.legacy_id = click_stats_hourly.source_id)
WHERE source_id != '' AND EXISTS (SELECT 1 FROM sources s WHERE s.legacy_id = click_stats_hourly.source_id);

-- ============ ③ 版本记录（收缩完成） ============
UPDATE app_meta SET value = '1.20.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
