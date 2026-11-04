-- 0010_flow_state.sql —— F3：Flow 状态参与点击决策。
-- active = 可被选中；inactive = 配置保留但不参与跳转（点击回退到 token 绑定 offer）。
ALTER TABLE flows ADD COLUMN state TEXT NOT NULL DEFAULT 'active';

UPDATE app_meta
   SET value = '1.8.0',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE key = 'schema_version';
