-- #255: additive, independent snapshots. These IDs include reserved synthetic
-- references larger than SQLite INTEGER; they deliberately do not reference objects.
CREATE TABLE progression_rollup_hours (
  id TEXT PRIMARY KEY NOT NULL,
  namespace TEXT NOT NULL,
  resource_role TEXT NOT NULL CHECK (resource_role IN ('preview', 'production')),
  event_schema TEXT NOT NULL CHECK (event_schema = 'progression.v1'),
  time_axis TEXT NOT NULL CHECK (time_axis = 'analytics-engine-timestamp'),
  campaign_id TEXT NOT NULL,
  capture_generation TEXT NOT NULL,
  hour_start_utc TEXT NOT NULL,
  published_snapshot_id TEXT,
  fence INTEGER NOT NULL DEFAULT 0 CHECK (fence >= 0),
  lease_owner TEXT,
  lease_expires_at TEXT,
  latest_attempt_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((lease_owner IS NULL) = (lease_expires_at IS NULL)),
  UNIQUE (namespace, resource_role, event_schema, time_axis, campaign_id, capture_generation, hour_start_utc)
);

CREATE TABLE progression_rollup_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  hour_id TEXT NOT NULL,
  fence INTEGER NOT NULL CHECK (fence > 0),
  state TEXT NOT NULL CHECK (state IN ('building', 'published', 'failed', 'lost_lease')),
  diagnostic_slot INTEGER NOT NULL CHECK (diagnostic_slot IN (1, 2)),
  expected_group_count INTEGER CHECK (expected_group_count BETWEEN 0 AND 1000),
  query_started_at TEXT NOT NULL,
  query_completed_at TEXT,
  published_at TEXT,
  finished_at TEXT,
  elapsed_ms REAL CHECK (elapsed_ms >= 0 AND elapsed_ms <= 9007199254740991),
  rows_read REAL CHECK (rows_read >= 0 AND rows_read <= 9007199254740991),
  bytes_read REAL CHECK (bytes_read >= 0 AND bytes_read <= 9007199254740991),
  failure_code TEXT,
  worker_version TEXT,
  UNIQUE (hour_id, fence),
  UNIQUE (hour_id, diagnostic_slot)
);

CREATE TABLE progression_stats_hourly (
  snapshot_id TEXT NOT NULL,
  group_key TEXT NOT NULL,
  flow_id TEXT NOT NULL,
  landing_id TEXT NOT NULL,
  actual_offer_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  flow_schema_revision TEXT NOT NULL,
  selection_stage TEXT NOT NULL CHECK (selection_stage IN ('before', 'after')),
  from_landing INTEGER NOT NULL CHECK (from_landing IN (0, 1)),
  events REAL NOT NULL CHECK (events > 0 AND events <= 9007199254740991),
  lp_views REAL NOT NULL CHECK (lp_views >= 0 AND lp_views <= 9007199254740991),
  lp_clicks REAL NOT NULL CHECK (lp_clicks >= 0 AND lp_clicks <= 9007199254740991),
  offer_visits REAL NOT NULL CHECK (offer_visits >= 0 AND offer_visits <= 9007199254740991),
  PRIMARY KEY (snapshot_id, group_key)
);
