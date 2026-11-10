-- Keep mutation receipts and pending KV publication in the same D1 transaction.
CREATE TABLE flow_runtime_mutations (
  id TEXT PRIMARY KEY,
  flow_id INTEGER NOT NULL,
  campaign_id TEXT,
  expected_runtime_revision TEXT NOT NULL,
  runtime_revision TEXT NOT NULL,
  action_type TEXT NOT NULL CHECK (action_type IN ('disable_flow', 'replace_direct_url')),
  action_value TEXT,
  task_id INTEGER,
  task_revision TEXT,
  publication_state TEXT NOT NULL DEFAULT 'pending' CHECK (publication_state IN ('pending', 'published')),
  publication_generation INTEGER NOT NULL DEFAULT 0,
  publish_token TEXT,
  publish_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  published_at TEXT
);
CREATE INDEX idx_flow_runtime_publication ON flow_runtime_mutations(publication_state, created_at, campaign_id);
CREATE INDEX idx_flow_runtime_publish_lease ON flow_runtime_mutations(campaign_id, publish_until);
