-- 0017_source_status.sql —— 给 sources 表补 status 列，保留 MaxConv 同步的 archived 语义。
-- 背景：MaxConv 流量源 191 个中 166 个为 archived，同步脚本需保留状态而非抹成 active。
-- 与 networks.status 对齐（active/paused/archived），默认 active，存量行即视为活跃。
ALTER TABLE sources ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived'));

UPDATE app_meta SET value = '1.15.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';