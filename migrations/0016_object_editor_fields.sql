-- 0016_object_editor_fields.sql —— F7 #3/#15–#21：对象编辑器字段补齐。
-- 只补“配置存储 + 校验”字段；点击/归因运行语义仍由 F3 系列字段决定（本迁移不改点击热路径）。
-- 结构化多行字段统一存 JSON 文本：{"name","value"} 数组；NULL/空串表示未配置。
ALTER TABLE campaigns ADD COLUMN domain_id TEXT;
ALTER TABLE campaigns ADD COLUMN alias TEXT;
ALTER TABLE campaigns ADD COLUMN group_name TEXT;
ALTER TABLE campaigns ADD COLUMN flow_rotation TEXT NOT NULL DEFAULT 'weighted';
ALTER TABLE campaigns ADD COLUMN cost_model TEXT NOT NULL DEFAULT 'cpc';
ALTER TABLE campaigns ADD COLUMN cost REAL NOT NULL DEFAULT 0;
ALTER TABLE campaigns ADD COLUMN parameters TEXT;
ALTER TABLE campaigns ADD COLUMN s2s_postbacks TEXT;

ALTER TABLE offers ADD COLUMN group_name TEXT;
ALTER TABLE offers ADD COLUMN network_id TEXT;
ALTER TABLE offers ADD COLUMN offer_type TEXT NOT NULL DEFAULT 'local';
ALTER TABLE offers ADD COLUMN redirect_type TEXT NOT NULL DEFAULT '302';
ALTER TABLE offers ADD COLUMN settings TEXT;
-- 列名避开 SQL 关键字 VALUES；API 字段名同样用 values_json。
ALTER TABLE offers ADD COLUMN values_json TEXT;

ALTER TABLE flows ADD COLUMN collect_clicks INTEGER NOT NULL DEFAULT 1;
ALTER TABLE flows ADD COLUMN schema_type TEXT NOT NULL DEFAULT 'redirect';
ALTER TABLE flows ADD COLUMN monitoring INTEGER NOT NULL DEFAULT 0;
ALTER TABLE flows ADD COLUMN notes TEXT;

ALTER TABLE sources ADD COLUMN template TEXT;
ALTER TABLE sources ADD COLUMN traffic_loss REAL NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN s2s_postback TEXT;

ALTER TABLE networks ADD COLUMN template TEXT;
ALTER TABLE networks ADD COLUMN offer_parameters TEXT;
ALTER TABLE networks ADD COLUMN postback_url TEXT;

ALTER TABLE landings ADD COLUMN group_name TEXT;
ALTER TABLE landings ADD COLUMN folder TEXT;

ALTER TABLE domains ADD COLUMN group_name TEXT;
ALTER TABLE domains ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE domains ADD COLUMN crawlers INTEGER NOT NULL DEFAULT 1;
ALTER TABLE domains ADD COLUMN admin_dashboard INTEGER NOT NULL DEFAULT 0;
ALTER TABLE domains ADD COLUMN https_only INTEGER NOT NULL DEFAULT 1;
ALTER TABLE domains ADD COLUMN index_page TEXT NOT NULL DEFAULT 'disabled';

UPDATE app_meta SET value = '1.14.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
