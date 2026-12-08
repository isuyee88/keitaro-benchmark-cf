-- 0078_source_s2s_min_payout.sql —— Source S2S 回传最低金额门槛（expand-only）。
-- 当 s2s_min_payout > 0 且转化 revenue/payout 低于该门槛时，不向广告平台发送 S2S 回传，防止微转化误导 SSP 算法推垃圾量。
ALTER TABLE sources ADD COLUMN s2s_min_payout REAL DEFAULT 0;
UPDATE app_meta SET value = '1.64.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'schema_version';
