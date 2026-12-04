import type { VisitorPairedRow } from "./visitor-binding";
import { executeBatch, hotPathSession, prepareStmt } from "../infra/db";

/** Filter original complete tuples from current metadata without fetching content or changing affinity targets. */
export async function loadEligiblePairedRows(
  database: D1Database,
  rows: readonly VisitorPairedRow[],
): Promise<readonly VisitorPairedRow[]> {
  const db = typeof database.withSession === "function" ? hotPathSession(database) : database;
  const landingIds = [...new Set(rows.map((row) => row.landingId).filter(Boolean))];
  const offerIds = [...new Set(rows.map((row) => row.offerId).filter(Boolean))];
  const results = await executeBatch<{ id: string | number }>(db, [
    prepareStmt(
      db,
      "SELECT id FROM landings WHERE id IN (SELECT value FROM json_each(?)) AND state='active' AND archived_at IS NULL",
      [JSON.stringify(landingIds)],
    ),
    prepareStmt(
      db,
      "SELECT id FROM offers WHERE id IN (SELECT value FROM json_each(?)) AND status='active' AND archived_at IS NULL",
      [JSON.stringify(offerIds)],
    ),
  ]);
  if (
    !Array.isArray(results) ||
    results.length !== 2 ||
    results.some((result) => result?.success !== true || !Array.isArray(result.results))
  )
    throw new Error("Live paired target storage unavailable");
  const availableLandings = new Set(results[0].results.map((row) => String(row.id)));
  const availableOffers = new Set(results[1].results.map((row) => String(row.id)));
  return rows.filter(
    (row) => (!row.landingId || availableLandings.has(row.landingId)) && availableOffers.has(row.offerId),
  );
}
