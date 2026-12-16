-- 0086_landing_modular_content.sql
-- Expand-only migration: support Cloudflare Pages static skeleton URL + modular JSON slot content on landings.
ALTER TABLE landings ADD COLUMN template_url TEXT;
ALTER TABLE landings ADD COLUMN modular_content_json TEXT;
