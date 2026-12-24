-- #1746 C2-5：postback_outbox 扩展多渠道出站列（s2s / fb_capi / tiktok_events / ga4_mp），expand-only。
ALTER TABLE postback_outbox ADD COLUMN channel TEXT NOT NULL DEFAULT 's2s';
ALTER TABLE postback_outbox ADD COLUMN payload_json TEXT;
CREATE INDEX IF NOT EXISTS idx_postback_outbox_channel_due ON postback_outbox(channel, state, available_at);
