-- 0089_offer_metadata_and_probe.sql
-- Expand-only migration: structured e-commerce product metadata, outbound direct/302 mode,
-- referer toggle, link probe snapshot, and dead-link handling policy on offers.
ALTER TABLE offers ADD COLUMN metadata_json TEXT;
ALTER TABLE offers ADD COLUMN outbound_mode TEXT NOT NULL DEFAULT 'direct';
ALTER TABLE offers ADD COLUMN hide_referer INTEGER NOT NULL DEFAULT 0;
ALTER TABLE offers ADD COLUMN probe_status_json TEXT;
ALTER TABLE offers ADD COLUMN on_dead_link TEXT NOT NULL DEFAULT 'pause_and_fallback';
