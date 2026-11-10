-- #190: durable, sampled Flow entry-click hours. Existing rollup rows are not imported.
-- A receipt and its complete row set become visible through one atomic pointer update.
CREATE TABLE flow_click_ledger_hours (
  hour_key TEXT PRIMARY KEY NOT NULL,
  resource_role TEXT NOT NULL CHECK (resource_role IN ('production', 'preview')),
  campaign_id TEXT NOT NULL,
  hour_start_utc TEXT NOT NULL,
  fence INTEGER NOT NULL DEFAULT 0 CHECK (fence BETWEEN 0 AND 9007199254740991),
  latest_attempt_id TEXT,
  published_snapshot_id TEXT,
  UNIQUE (resource_role, campaign_id, hour_start_utc)
);

CREATE TABLE flow_click_ledger_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  hour_key TEXT NOT NULL REFERENCES flow_click_ledger_hours(hour_key),
  fence INTEGER NOT NULL CHECK (fence BETWEEN 1 AND 9007199254740991),
  group_count INTEGER NOT NULL CHECK (group_count BETWEEN 0 AND 1000),
  total_clicks REAL NOT NULL CHECK (total_clicks BETWEEN 0 AND 9007199254740991),
  query_started_at TEXT NOT NULL,
  query_completed_at TEXT NOT NULL,
  published_at TEXT NOT NULL,
  elapsed_ms REAL NOT NULL CHECK (elapsed_ms BETWEEN 0 AND 9007199254740991),
  rows_read REAL NOT NULL CHECK (rows_read BETWEEN 0 AND 9007199254740991),
  bytes_read REAL NOT NULL CHECK (bytes_read BETWEEN 0 AND 9007199254740991),
  UNIQUE (hour_key, fence)
);

CREATE TABLE flow_click_ledger_counts (
  snapshot_id TEXT NOT NULL REFERENCES flow_click_ledger_snapshots(id),
  flow_id TEXT NOT NULL,
  clicks REAL NOT NULL CHECK (clicks BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (snapshot_id, flow_id)
);
