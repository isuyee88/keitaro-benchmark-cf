-- 0055_landing_action.sql —— #294 Landing Action 子类型（L14）配置面（expand-only）。
-- 语义：type='action' 的落地页需要动作类型与载荷；非 action 落地页这两列为 NULL。
--   action_type    = 复用 Flow Action 枚举（shared/flow-display-labels.ts FLOW_ACTION_TYPES 的同名子集），
--                    取值由 src/lib/entities.ts landingSchema.superRefine 校验，DB 层不设 CHECK（expand-only 便于后续扩展）。
--   action_payload = 动作载荷（如 show_text 文案、send_to_campaign 目标），表单层限 ≤64KB UTF-8。
-- 兼容：既有行两列为 NULL，行为不变；运行时仍按 local/redirect 交付（action 运行时接线由 #104 S3 跟踪）。
ALTER TABLE landings ADD COLUMN action_type TEXT;
ALTER TABLE landings ADD COLUMN action_payload TEXT;
UPDATE app_meta SET value = '1.31.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
