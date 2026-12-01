-- 0065_users_token_version.sql —— #666 A3 / #680：管理会话吊销与续期。
-- 为 users 增加 token_version：登录时把当前版本写进 JWT claims；requireAdmin 想
-- 撤销时（改密/改角色/改权限/归档）递增版本，令牌即刻失效（12h 窗口内立即吊销）。
-- expand-only：ADD COLUMN，不改既有列/行；旧行默认 1 向后兼容（旧令牌无 tv 视为 1）。
ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;