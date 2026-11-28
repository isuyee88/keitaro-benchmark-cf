-- #495: append-only observations of accepted status changes. No historical backfill:
-- conversions.created_at may be a partner timestamp, not a known transition time.
ALTER TABLE conversions ADD COLUMN audit_source TEXT NOT NULL DEFAULT 'legacy_writer'
  CHECK(audit_source IN ('legacy_writer','import','postback'));
ALTER TABLE conversions ADD COLUMN click_datetime TEXT;
-- Only upgraded writers change this token. Legacy/rollback writers must keep their
-- original D1 meta.changes=1 semantics and do not claim to record audit history.
ALTER TABLE conversions ADD COLUMN audit_write_token TEXT;

CREATE TABLE conversion_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversion_row_id INTEGER NOT NULL REFERENCES conversions(id),
  from_status TEXT,
  from_conversion_type TEXT,
  from_status_raw TEXT,
  to_status TEXT NOT NULL,
  to_conversion_type TEXT NOT NULL,
  to_status_raw TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('legacy_writer','import','postback')),
  observed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_conversion_status_history_row ON conversion_status_history(conversion_row_id,id DESC);

-- Triggers keep observations atomic with the existing conversion/outbox batch.
-- Legacy writers remain compatible during expand-before-upload and rollback.
CREATE TRIGGER conversion_status_history_insert AFTER INSERT ON conversions
WHEN NEW.audit_write_token IS NOT NULL
BEGIN
  INSERT INTO conversion_status_history
    (conversion_row_id,to_status,to_conversion_type,to_status_raw,source)
  VALUES (NEW.id,NEW.status,COALESCE(NEW.conversion_type,NEW.status),NEW.status_raw,NEW.audit_source);
END;

CREATE TRIGGER conversion_status_history_update AFTER UPDATE OF status,conversion_type,status_raw ON conversions
WHEN OLD.audit_write_token IS NOT NEW.audit_write_token AND
  (OLD.status IS NOT NEW.status OR OLD.conversion_type IS NOT NEW.conversion_type OR OLD.status_raw IS NOT NEW.status_raw)
BEGIN
  INSERT INTO conversion_status_history
    (conversion_row_id,from_status,from_conversion_type,from_status_raw,to_status,to_conversion_type,to_status_raw,source)
  VALUES (NEW.id,OLD.status,COALESCE(OLD.conversion_type,OLD.status),OLD.status_raw,
    NEW.status,COALESCE(NEW.conversion_type,NEW.status),NEW.status_raw,NEW.audit_source);
END;
