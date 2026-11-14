-- Management-only CAS snapshots. These rows never authorize a click or a CTA.
-- Keep legacy arbitrary/empty local HTML separate from executable runtime history.
CREATE TABLE landing_publication_guard_snapshots (
  landing_id TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL CHECK (length(snapshot_hash) = 64 AND snapshot_hash NOT GLOB '*[^0-9a-f]*'),
  metadata_json TEXT NOT NULL CHECK (length(CAST(metadata_json AS BLOB)) <= 65536),
  html TEXT CHECK (html IS NULL OR length(CAST(html AS BLOB)) <= 1048576),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (landing_id, snapshot_hash)
);
CREATE TRIGGER landing_publication_guard_snapshot_immutable_insert BEFORE INSERT ON landing_publication_guard_snapshots
WHEN EXISTS (SELECT 1 FROM landing_publication_guard_snapshots
  WHERE landing_id=NEW.landing_id AND snapshot_hash=NEW.snapshot_hash
    AND (metadata_json IS NOT NEW.metadata_json OR html IS NOT NEW.html))
BEGIN SELECT RAISE(ABORT, 'Landing publication snapshot conflict'); END;
CREATE TRIGGER landing_publication_guard_snapshot_immutable_update BEFORE UPDATE ON landing_publication_guard_snapshots
BEGIN SELECT RAISE(ABORT, 'immutable Landing publication snapshot'); END;
CREATE TRIGGER landing_publication_guard_snapshot_immutable_delete BEFORE DELETE ON landing_publication_guard_snapshots
BEGIN SELECT RAISE(ABORT, 'immutable Landing publication snapshot'); END;
