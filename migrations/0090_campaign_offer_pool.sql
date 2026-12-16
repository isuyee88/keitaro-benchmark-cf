-- Phase 2 (#1613): Campaign 候选 Offer 池与 Landing->Offer 反向引用索引（expand-only）
CREATE TABLE IF NOT EXISTS campaign_offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL,
  offer_id INTEGER NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(campaign_id, offer_id)
);

CREATE INDEX IF NOT EXISTS idx_campaign_offers_campaign
  ON campaign_offers(campaign_id, sort_order, id);

CREATE INDEX IF NOT EXISTS idx_campaign_offers_offer
  ON campaign_offers(offer_id);

CREATE TABLE IF NOT EXISTS landing_offer_refs (
  landing_id INTEGER NOT NULL,
  offer_id INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'puck',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (landing_id, offer_id, source)
);

CREATE INDEX IF NOT EXISTS idx_landing_offer_refs_offer
  ON landing_offer_refs(offer_id);
