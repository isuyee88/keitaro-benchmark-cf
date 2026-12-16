-- 0087_landing_templates.sql
-- 可复用模块化着陆页模板库（支持另存为自定义模板、渠道分类与风格皮肤）。
CREATE TABLE IF NOT EXISTS landing_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'cps',
  description TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT 'rehub-green',
  template_url TEXT,
  modular_content_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  archived_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_landing_templates_active
  ON landing_templates (archived_at, updated_at DESC);
