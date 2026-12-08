-- 0077_conversion_dimensions.sql —— conversions 表扩展点击维度快照（expand-only），支持报表/趋势按任意维度直接聚合转化与收入。
-- 兼容：既有行新增列为 NULL，后续可按需回填；新增转化在 postback/import 时自动写入。
ALTER TABLE conversions ADD COLUMN country TEXT;
ALTER TABLE conversions ADD COLUMN device TEXT;
ALTER TABLE conversions ADD COLUMN os TEXT;
ALTER TABLE conversions ADD COLUMN browser TEXT;
ALTER TABLE conversions ADD COLUMN sub_id_1 TEXT;
ALTER TABLE conversions ADD COLUMN sub_id_2 TEXT;
ALTER TABLE conversions ADD COLUMN sub_id_3 TEXT;
ALTER TABLE conversions ADD COLUMN sub_id_4 TEXT;
ALTER TABLE conversions ADD COLUMN sub_id_5 TEXT;
ALTER TABLE conversions ADD COLUMN mobile_operator TEXT;
ALTER TABLE conversions ADD COLUMN site TEXT;

CREATE INDEX IF NOT EXISTS idx_conversions_sub1_created ON conversions(sub_id_1, created_at);
CREATE INDEX IF NOT EXISTS idx_conversions_country_created ON conversions(country, created_at);
CREATE INDEX IF NOT EXISTS idx_conversions_device_created ON conversions(device, created_at);

UPDATE app_meta SET value = '1.63.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
