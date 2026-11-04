-- 0012_conversion_type.sql —— F5：Keitaro 转化类型（展示/筛选口径）。
-- status 继续作为计量桶 approved|rejected（报表/汇总不重建）；conversion_type 存规范类型：
-- sale | lead | registration | deposit | trash | rejected | custom。
-- 存量行按原桶回填（approved/rejected），新写入由 postback 归一。
ALTER TABLE conversions ADD COLUMN conversion_type TEXT NOT NULL DEFAULT '';
UPDATE conversions SET conversion_type = status WHERE conversion_type = '';

UPDATE app_meta
   SET value = '1.10.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';
