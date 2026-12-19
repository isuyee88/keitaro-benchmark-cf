import { executeBatch, prepareStmt, queryAll, queryOne } from "../infra/db";

export interface CampaignOfferPoolItem {
  offerId: string;
  name: string;
  url: string;
  status: string;
  payout: number;
  currency: string;
  isPrimary: boolean;
  sortOrder: number;
}

export interface CampaignOfferPoolInput {
  offerId: string;
  isPrimary?: boolean;
  sortOrder?: number;
}

export async function listCampaignOffers(db: D1Database, campaignId: string): Promise<CampaignOfferPoolItem[]> {
  const rows = await queryAll<{
    offer_id: number | string;
    is_primary: number;
    sort_order: number;
    name: string;
    url: string;
    status: string;
    payout: number;
    currency: string;
  }>(
    db,
    `SELECT co.offer_id, co.is_primary, co.sort_order, o.name, o.url, o.status, o.payout, o.currency
       FROM campaign_offers co
       JOIN offers o ON CAST(o.id AS TEXT) = CAST(co.offer_id AS TEXT) AND o.archived_at IS NULL
      WHERE CAST(co.campaign_id AS TEXT) = ?
      ORDER BY co.is_primary DESC, co.sort_order ASC, co.id ASC`,
    [campaignId],
  );
  if (rows.length > 0) {
    return rows.map((r) => ({
      offerId: String(r.offer_id),
      name: String(r.name),
      url: String(r.url),
      status: String(r.status),
      payout: Number(r.payout ?? 0),
      currency: String(r.currency ?? "USD"),
      isPrimary: Number(r.is_primary) === 1,
      sortOrder: Number(r.sort_order ?? 0),
    }));
  }

  // Fallback to campaigns.default_offer_id when pool hasn't been explicitly saved yet
  const camp = await queryOne<{ default_offer_id: number | string | null }>(
    db,
    "SELECT default_offer_id FROM campaigns WHERE id = ? AND archived_at IS NULL",
    [campaignId],
  );
  if (!camp || camp.default_offer_id == null) return [];
  const offer = await queryOne<{
    id: number | string;
    name: string;
    url: string;
    status: string;
    payout: number;
    currency: string;
  }>(db, "SELECT id, name, url, status, payout, currency FROM offers WHERE id = ? AND archived_at IS NULL", [
    String(camp.default_offer_id),
  ]);
  if (!offer) return [];
  return [
    {
      offerId: String(offer.id),
      name: String(offer.name),
      url: String(offer.url),
      status: String(offer.status),
      payout: Number(offer.payout ?? 0),
      currency: String(offer.currency ?? "USD"),
      isPrimary: true,
      sortOrder: 0,
    },
  ];
}

export function normalizeCampaignOfferInputs(items: CampaignOfferPoolInput[]): Array<{
  offerId: string;
  isPrimary: boolean;
  sortOrder: number;
}> {
  const deduped: Array<{ offerId: string; isPrimary: boolean; sortOrder: number }> = [];
  const seen = new Set<string>();
  for (const item of items) {
    const id = String(item.offerId ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    deduped.push({
      offerId: id,
      isPrimary: Boolean(item.isPrimary),
      sortOrder: typeof item.sortOrder === "number" ? item.sortOrder : deduped.length,
    });
  }
  if (deduped.length === 0) return [];
  const primaryIdx = deduped.findIndex((i) => i.isPrimary);
  const chosenIdx = primaryIdx === -1 ? 0 : primaryIdx;
  return deduped.map((item, idx) => ({
    ...item,
    isPrimary: idx === chosenIdx,
    sortOrder: idx,
  }));
}

export async function replaceCampaignOffers(
  db: D1Database,
  campaignId: string,
  items: CampaignOfferPoolInput[],
): Promise<{ ok: true; items: CampaignOfferPoolItem[]; primaryOfferId: string | null } | { ok: false; error: string }> {
  const normalized = normalizeCampaignOfferInputs(items);
  if (normalized.length > 0) {
    const ids = normalized.map((i) => i.offerId);
    const existing = await queryAll<{ id: number | string }>(
      db,
      `SELECT id FROM offers WHERE id IN (SELECT value FROM json_each(?)) AND archived_at IS NULL`,
      [JSON.stringify(ids)],
    );
    const validSet = new Set(existing.map((r) => String(r.id)));
    const missing = ids.filter((id) => !validSet.has(id));
    if (missing.length > 0) {
      return { ok: false, error: `Offers not found or archived: ${missing.join(", ")}` };
    }
  }

  const primary = normalized.find((i) => i.isPrimary) ?? null;
  const stmts = [
    prepareStmt(db, "DELETE FROM campaign_offers WHERE CAST(campaign_id AS TEXT) = ?", [campaignId]),
    ...normalized.map((item) =>
      prepareStmt(
        db,
        "INSERT INTO campaign_offers (campaign_id, offer_id, is_primary, sort_order) VALUES (?, ?, ?, ?)",
        [campaignId, item.offerId, item.isPrimary ? 1 : 0, item.sortOrder],
      ),
    ),
    prepareStmt(
      db,
      "UPDATE campaigns SET default_offer_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL",
      [primary ? primary.offerId : null, campaignId],
    ),
  ];

  await executeBatch(db, stmts);
  const updated = await listCampaignOffers(db, campaignId);
  return { ok: true, items: updated, primaryOfferId: primary ? primary.offerId : null };
}

export async function syncLandingOfferRefs(
  db: D1Database,
  landingId: string,
  offerIds: string[],
  source: "puck" | "html" | "routing" = "puck",
): Promise<void> {
  const uniqueIds = [...new Set(offerIds.map((id) => String(id).trim()).filter(Boolean))];
  const stmts = [
    prepareStmt(db, "DELETE FROM landing_offer_refs WHERE CAST(landing_id AS TEXT) = ? AND source = ?", [
      landingId,
      source,
    ]),
    ...uniqueIds.map((offerId) =>
      prepareStmt(db, "INSERT OR IGNORE INTO landing_offer_refs (landing_id, offer_id, source) VALUES (?, ?, ?)", [
        landingId,
        offerId,
        source,
      ]),
    ),
  ];
  await executeBatch(db, stmts);
}

export async function listLandingsReferencingOffer(db: D1Database, offerId: string): Promise<string[]> {
  const rows = await queryAll<{ landing_id: number | string }>(
    db,
    "SELECT DISTINCT landing_id FROM landing_offer_refs WHERE CAST(offer_id AS TEXT) = ?",
    [offerId],
  );
  return rows.map((r) => String(r.landing_id));
}
