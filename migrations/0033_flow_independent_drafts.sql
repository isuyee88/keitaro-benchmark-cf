-- #242: preserve paired configurations; independent pools are inactive drafts only.
ALTER TABLE flows ADD COLUMN landing_offer_mode TEXT NOT NULL DEFAULT 'paired'
  CHECK (landing_offer_mode IN ('paired', 'independent'));
ALTER TABLE flows ADD COLUMN schema_revision TEXT NOT NULL DEFAULT 'legacy';

CREATE TABLE flow_landing_pool (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  flow_id INTEGER NOT NULL,
  landing_id INTEGER NOT NULL,
  weight INTEGER NOT NULL DEFAULT 100 CHECK (typeof(weight) = 'integer' AND weight BETWEEN 0 AND 10000),
  position INTEGER NOT NULL DEFAULT 0 CHECK (typeof(position) = 'integer' AND position BETWEEN 0 AND 10000),
  UNIQUE (flow_id, landing_id)
);
CREATE INDEX idx_flow_landing_pool_order ON flow_landing_pool(flow_id, position, id);
CREATE TABLE flow_offer_pool (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  flow_id INTEGER NOT NULL,
  offer_id INTEGER NOT NULL,
  weight INTEGER NOT NULL DEFAULT 100 CHECK (typeof(weight) = 'integer' AND weight BETWEEN 0 AND 10000),
  position INTEGER NOT NULL DEFAULT 0 CHECK (typeof(position) = 'integer' AND position BETWEEN 0 AND 10000),
  UNIQUE (flow_id, offer_id)
);
CREATE INDEX idx_flow_offer_pool_order ON flow_offer_pool(flow_id, position, id);

-- Validate again inside the write transaction, after the API's read-only preflight.
CREATE TRIGGER flow_landing_pool_target BEFORE INSERT ON flow_landing_pool
WHEN NOT EXISTS (SELECT 1 FROM landings WHERE id = NEW.landing_id AND archived_at IS NULL AND state <> 'archived')
BEGIN SELECT RAISE(ABORT, 'invalid independent pool target'); END;
CREATE TRIGGER flow_offer_pool_target BEFORE INSERT ON flow_offer_pool
WHEN NOT EXISTS (SELECT 1 FROM offers WHERE id = NEW.offer_id AND archived_at IS NULL AND status <> 'archived')
BEGIN SELECT RAISE(ABORT, 'invalid independent pool target'); END;

-- Applies to individual, bulk and retention purges without a pre-delete race.
CREATE TRIGGER flow_schema_children_purge AFTER DELETE ON flows
BEGIN
  DELETE FROM flow_schema_rows WHERE flow_id = OLD.id;
  DELETE FROM flow_landing_pool WHERE flow_id = OLD.id;
  DELETE FROM flow_offer_pool WHERE flow_id = OLD.id;
END;
