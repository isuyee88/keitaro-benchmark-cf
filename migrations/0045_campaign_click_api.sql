-- #135: Click API credentials are independent of the legacy Campaign token field.
-- Missing credential rows mean disabled. Only SHA-256 digests are persisted.
CREATE TABLE campaign_click_api_tokens (
  campaign_id INTEGER PRIMARY KEY,
  token_hash TEXT UNIQUE CHECK (
    token_hash IS NULL OR (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*')
  ),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  issued_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (enabled = 0 OR token_hash IS NOT NULL)
);
