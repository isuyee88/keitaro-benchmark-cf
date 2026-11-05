-- 0018_groups.sql —— #22 Groups 对象与对象归属。
-- 设计：groups.name 唯一；对象以 group_name 文本引用（与存量字段一致），
-- 服务端在改名时级联更新，删除时拒绝仍被引用的 Group（见 routes/admin.ts）。
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_groups_created ON groups(created_at DESC, id DESC);

-- Sources / Networks 此前没有 Group 字段（Campaigns/Offers/Landings/Domains 已在 0016 补齐）。
ALTER TABLE sources ADD COLUMN group_name TEXT;
ALTER TABLE networks ADD COLUMN group_name TEXT;

-- 存量 group_name 收编为 Group 行（幂等：name 唯一 + INSERT OR IGNORE）。
INSERT OR IGNORE INTO groups (id, name)
SELECT lower(hex(randomblob(16))), group_name FROM (
  SELECT DISTINCT group_name FROM campaigns WHERE group_name IS NOT NULL AND trim(group_name) <> ''
  UNION SELECT DISTINCT group_name FROM offers WHERE group_name IS NOT NULL AND trim(group_name) <> ''
  UNION SELECT DISTINCT group_name FROM landings WHERE group_name IS NOT NULL AND trim(group_name) <> ''
  UNION SELECT DISTINCT group_name FROM domains WHERE group_name IS NOT NULL AND trim(group_name) <> ''
);

UPDATE app_meta SET value = '1.16.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
