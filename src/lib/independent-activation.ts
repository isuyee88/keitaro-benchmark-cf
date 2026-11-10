import { hasControlledLandingCta } from "./runtime-versions";

type PoolRow = Record<string, unknown>;

/** Inactive drafts may be incomplete. Activation requires deliverable local content and an active Offer. */
export async function independentActivationError(
  db: D1Database,
  landings: readonly PoolRow[],
  offers: readonly PoolRow[],
): Promise<string | null> {
  const offerIds = offers.filter((row) => Number(row.weight ?? 100) > 0).map((row) => String(row.offer_id));
  if (!offerIds.length) return "active independent Flows require a positive-weight Offer pool";
  const activeOffer = await db
    .prepare(
      `SELECT id FROM offers WHERE archived_at IS NULL AND status='active'
    AND id IN (${offerIds.map(() => "?").join(",")}) LIMIT 1`,
    )
    .bind(...offerIds)
    .first();
  if (!activeOffer) return "active independent Flows require an active Offer";
  if (!landings.length) return null;
  const landingIds = landings.filter((row) => Number(row.weight ?? 100) > 0).map((row) => String(row.landing_id));
  if (!landingIds.length) return "active independent Flows require a positive-weight Landing or an empty Landing pool";
  const result = await db
    .prepare(
      `SELECT id,html,type,state FROM landings WHERE archived_at IS NULL
    AND id IN (${landingIds.map(() => "?").join(",")})`,
    )
    .bind(...landingIds)
    .all<{
      id: string;
      html: string | null;
      type: string;
      state: string;
    }>();
  if (
    result.results.length !== landingIds.length ||
    result.results.some(
      (row) => row.type !== "local" || typeof row.html !== "string" || !hasControlledLandingCta(row.html),
    )
  )
    return 'independent Landing pages require local HTML with an explicit <a href="{offer}"> CTA';
  return result.results.some((row) => row.state === "active")
    ? null
    : "active independent Flows require an active Landing";
}
