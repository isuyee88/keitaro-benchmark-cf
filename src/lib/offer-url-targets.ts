import { validOfferUrl } from "./offer-url";

interface OfferUrlSnapshot {
  id: string | number;
  url: string;
}

/** Management only: an exhausted cap cannot waive the original URL, because it may recover. */
export async function prepareOfferUrlTargets(
  db: D1Database,
  offerIds: readonly string[],
): Promise<{ offerId: string; error: string } | { sql: string; params: unknown[] }> {
  const ids = [...new Set(offerIds)];
  const rows = ids.length
    ? (
        await db
          .prepare(
            "SELECT id,url FROM offers WHERE id IN (SELECT value FROM json_each(?)) AND status='active' AND archived_at IS NULL",
          )
          .bind(JSON.stringify(ids))
          .all<OfferUrlSnapshot>()
      ).results
    : [];
  for (const offerId of ids) {
    const row = rows.find((candidate) => String(candidate.id) === offerId);
    if (!row) return { offerId, error: "missing, paused or archived; choose an active Offer" };
    if (!validOfferUrl(row.url))
      return { offerId, error: "original Offer URL must be an absolute HTTP(S) URL with a hostname" };
  }
  // Compare the checked original text inside the eventual parent write, not merely its state.
  return {
    sql: `NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (
      SELECT 1 FROM offers WHERE id=json_extract(ref.value,'$.id')
      AND url IS json_extract(ref.value,'$.url') AND status='active' AND archived_at IS NULL))`,
    params: [JSON.stringify(rows)],
  };
}
