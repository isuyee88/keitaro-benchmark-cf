import { hasControlledLandingCta } from "./runtime-versions";
import { queryAll, queryOne } from "../infra/db";
import { isLandingRedirectTemplate } from "./click-response";
import { flowCampaignLinkSql } from "./flow-visibility";
import {
  landingPublicationGuard,
  saveLandingPublicationSnapshot,
  type LandingPublicationGuard,
} from "./landing-publication-guard";

const REDIRECT_TYPES = new Set(["302", "meta", "js", "double_meta", "without_referrer", "middleware"]);

function isValidLocalLanding(type: unknown, html: unknown, url: unknown): boolean {
  return type === "local" && url == null && typeof html === "string" && hasControlledLandingCta(html);
}

function isValidRedirectLanding(
  type: unknown,
  html: unknown,
  url: unknown,
  redirectType: unknown,
  audience: string,
): boolean {
  return (
    type === "redirect" &&
    html == null &&
    typeof url === "string" &&
    REDIRECT_TYPES.has(String(redirectType)) &&
    isLandingRedirectTemplate(url, audience)
  );
}

function isValidActionLanding(type: unknown, url: unknown, actionType: unknown): boolean {
  return type === "action" && url == null && typeof actionType === "string" && actionType.length > 0;
}

function isValidPreloadLanding(type: unknown, html: unknown, url: unknown, audience: string): boolean {
  return type === "preload" && html == null && typeof url === "string" && isLandingRedirectTemplate(url, audience);
}

export function independentLandingShapeError(
  type: unknown,
  html: unknown,
  url?: unknown,
  redirectType: unknown = "302",
  audience = "https://tracker.invalid",
  actionType?: unknown,
): string | null {
  if (
    isValidLocalLanding(type, html, url) ||
    isValidRedirectLanding(type, html, url, redirectType, audience) ||
    isValidPreloadLanding(type, html, url, audience) ||
    isValidActionLanding(type, url, actionType)
  ) {
    return null;
  }
  return 'independent Landing pages require local HTML with an explicit <a href="{offer}"> CTA';
}

export const independentLandingReferences = `SELECT 1 FROM flow_landing_pool p JOIN flows f ON f.id=p.flow_id
  JOIN (${flowCampaignLinkSql()}) link ON link.flow_id=f.id
  JOIN campaigns c ON CAST(c.id AS TEXT)=link.campaign_id
  WHERE p.landing_id=? AND p.weight>0 AND f.state='active'
  AND f.archived_at IS NULL AND f.landing_offer_mode='independent' AND c.state='active' AND c.archived_at IS NULL
  AND (link.linked=0 OR link.state='active')`;

/** Capture validated content so an activation cannot race a Landing edit. */
export async function independentLandingGuard(
  db: D1Database,
  ids: readonly string[],
): Promise<{ error: string } | LandingPublicationGuard> {
  const unique = [...new Set(ids)];
  const rows: Array<{
    id: number | string;
    html: string | null;
    type: string;
    url: string | null;
    redirect_type: string;
  }> = [];
  for (const id of unique) {
    const row = await queryOne<{
      id: number | string;
      html: string | null;
      type: string;
      url: string | null;
      redirect_type: string;
      action_type: string | null;
    }>(
      db,
      "SELECT id,html,type,url,redirect_type,action_type FROM landings WHERE id=? AND state='active' AND archived_at IS NULL",
      [id],
    );
    if (
      !row ||
      independentLandingShapeError(
        row.type,
        row.html,
        row.url,
        row.redirect_type,
        "https://tracker.invalid",
        row.action_type,
      )
    )
      return { error: "independent Landing target changed; local HTML with an explicit CTA is required" };
    rows.push(row);
  }
  const references = [];
  for (const row of rows) references.push(await saveLandingPublicationSnapshot(db, row));
  return landingPublicationGuard(references);
}

type PoolRow = Record<string, unknown>;

/** Inactive drafts may be incomplete. Activation requires deliverable local content and an active Offer. */
export async function independentActivationError(
  db: D1Database,
  landings: readonly PoolRow[],
  offers: readonly PoolRow[],
): Promise<string | null> {
  const offerIds = offers.filter((row) => Number(row.weight ?? 100) > 0).map((row) => String(row.offer_id));
  if (!offerIds.length) return "active independent Flows require a positive-weight Offer pool";
  const activeOffer = await queryOne(
    db,
    `SELECT id FROM offers WHERE archived_at IS NULL AND status='active'
    AND id IN (${offerIds.map(() => "?").join(",")}) LIMIT 1`,
    offerIds,
  );
  if (!activeOffer) return "active independent Flows require an active Offer";
  if (!landings.length) return null;
  const landingIds = landings.filter((row) => Number(row.weight ?? 100) > 0).map((row) => String(row.landing_id));
  if (!landingIds.length) return "active independent Flows require a positive-weight Landing or an empty Landing pool";
  const landingRows = await queryAll<{
    id: string;
    html: string | null;
    type: string;
    url: string | null;
    redirect_type: string;
    action_type: string | null;
    state: string;
  }>(
    db,
    `SELECT id,html,type,url,redirect_type,action_type,state FROM landings WHERE archived_at IS NULL
    AND id IN (${landingIds.map(() => "?").join(",")})`,
    landingIds,
  );
  if (
    landingRows.length !== landingIds.length ||
    landingRows.some(
      (row) =>
        independentLandingShapeError(
          row.type,
          row.html,
          row.url,
          row.redirect_type,
          "https://tracker.invalid",
          row.action_type,
        ) !== null,
    )
  )
    return 'independent Landing pages require local HTML with an explicit <a href="{offer}"> CTA';
  return landingRows.some((row) => row.state === "active")
    ? null
    : "active independent Flows require an active Landing";
}
