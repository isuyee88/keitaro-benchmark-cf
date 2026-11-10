-- A conversion itself is the capacity ledger. Its contribution changes in the same
-- transaction as status, attribution references and the postback outbox version.
ALTER TABLE conversions ADD COLUMN capacity_counted INTEGER NOT NULL DEFAULT 0 CHECK (capacity_counted IN (0,1));
UPDATE conversions SET capacity_counted = 1
WHERE conversion_type IN ('sale','lead','registration','deposit','approved');
CREATE INDEX idx_conversions_capacity ON conversions(offer_id, capacity_counted, created_at);

-- Optional lifetime cap complements the existing daily cap. NULL means unlimited.
ALTER TABLE offers ADD COLUMN total_cap INTEGER CHECK (total_cap IS NULL OR total_cap >= 0);
