-- 0066_network_postback_key.sql —— #666 A2：每 Network 独立回传密钥。
-- 只存 SHA-256 摘要（postback_key_hash）与展示用前缀（postback_key_prefix）；明文只在生成/轮换时返回一次。
-- expand-only：只加列和索引，不改既有列/行；旧行三列均为 NULL，全局 POSTBACK_KEY 路径不受影响。
ALTER TABLE networks ADD COLUMN postback_key_hash TEXT;
ALTER TABLE networks ADD COLUMN postback_key_prefix TEXT;
ALTER TABLE networks ADD COLUMN postback_key_rotated_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_networks_postback_key_hash ON networks(postback_key_hash) WHERE postback_key_hash IS NOT NULL;
