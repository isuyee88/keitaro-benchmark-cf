-- Monitoring settings have their own CAS revision, separate from run receipts.
ALTER TABLE monitoring_tasks ADD COLUMN task_revision TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE monitoring_tasks ADD COLUMN lease_token TEXT;
ALTER TABLE monitoring_tasks ADD COLUMN lease_until TEXT;
ALTER TABLE monitoring_tasks ADD COLUMN alternative_urls TEXT NOT NULL DEFAULT '';
ALTER TABLE monitoring_tasks ADD COLUMN scan_page INTEGER NOT NULL DEFAULT 0 CHECK (scan_page IN (0, 1));

UPDATE monitoring_tasks SET task_revision = lower(hex(randomblob(16)));
CREATE TRIGGER monitoring_task_revision_insert AFTER INSERT ON monitoring_tasks
BEGIN
  UPDATE monitoring_tasks SET task_revision = lower(hex(randomblob(16))) WHERE id = NEW.id;
END;
CREATE TRIGGER monitoring_task_revision_update AFTER UPDATE OF
  flow_id, target_type, target_value, condition_type, condition_value, action_type,
  action_value, interval_minutes, state, alternative_urls, scan_page ON monitoring_tasks
WHEN NEW.task_revision = OLD.task_revision
BEGIN
  UPDATE monitoring_tasks
    SET task_revision = lower(hex(randomblob(16))), lease_token = NULL, lease_until = NULL
    WHERE id = NEW.id;
END;

-- Keep history even when a task is subsequently edited or explicitly removed.
CREATE TABLE monitoring_events (
  id TEXT PRIMARY KEY,
  task_id INTEGER NOT NULL,
  flow_id INTEGER NOT NULL,
  task_revision TEXT NOT NULL,
  flow_revision TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('manual', 'cron')),
  started_at TEXT NOT NULL,
  completed_at TEXT,
  condition_outcome TEXT NOT NULL,
  cause TEXT NOT NULL,
  action_type TEXT NOT NULL,
  action_state TEXT NOT NULL,
  action_applied INTEGER NOT NULL DEFAULT 0 CHECK (action_applied IN (0, 1)),
  action_reason TEXT
);
CREATE INDEX idx_monitoring_events_flow ON monitoring_events(flow_id, started_at DESC, id DESC);
CREATE INDEX idx_monitoring_tasks_lease ON monitoring_tasks(state, lease_until, last_run_at);
