-- Phase 3 (#1613): Landing page URL-less HMAC one-time gate & HttpOnly session policy.
ALTER TABLE landings ADD COLUMN gate_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE landings ADD COLUMN gate_mode TEXT NOT NULL DEFAULT 'off';
ALTER TABLE landings ADD COLUMN gate_block_action TEXT NOT NULL DEFAULT '403';
ALTER TABLE landings ADD COLUMN gate_fallback_url TEXT;
ALTER TABLE landings ADD COLUMN gate_safe_html TEXT;
ALTER TABLE landings ADD COLUMN gate_ttl_seconds INTEGER NOT NULL DEFAULT 900;
