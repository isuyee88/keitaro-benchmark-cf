-- Keep the original atomic creation response across retries and later Flow edits.
-- No foreign key: a receipt remains authoritative after an explicit Flow purge.
CREATE TABLE flow_creation_receipts (
  request_id TEXT PRIMARY KEY NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  flow_id INTEGER NOT NULL,
  response_json TEXT NOT NULL CHECK (json_valid(response_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
