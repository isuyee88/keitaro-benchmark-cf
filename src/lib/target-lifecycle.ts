import { campaignLiveFlowSql, flowCampaignLinkSql } from "./flow-visibility";

type TargetEntity = "offers" | "landings";

/** Same bound query supplies both the UPDATE predicate and human-readable blocker IDs. */
export function liveTargetReferences(entity: TargetEntity, id: string) {
  const column = entity === "offers" ? "offer_id" : "landing_id";
  const pool = entity === "offers" ? "flow_offer_pool" : "flow_landing_pool";
  // The Campaign's default Offer is a per-Campaign fallback, so it can only be resolved from the
  // association's Campaign — `flows.campaign_id` is a derived mirror naming one arbitrary link.
  // `f.campaign_id` inside `live` is REQUIRED to be the association: see the column list below.
  const fallback =
    entity === "offers"
      ? ",(SELECT NULLIF(default_offer_id,'') FROM campaigns WHERE CAST(id AS TEXT)=f.campaign_id)"
      : "";
  const campaignFallback =
    entity === "offers"
      ? `
    UNION ALL
    SELECT CAST(c.id AS TEXT), '' FROM campaigns c, target t
    WHERE c.state='active' AND c.archived_at IS NULL AND c.default_offer_id=t.id
      AND NOT ${campaignLiveFlowSql("CAST(c.id AS TEXT)", 1)}
      AND NOT ${campaignLiveFlowSql("CAST(c.id AS TEXT)", 2, true)}
  `
      : "";
  // Zero weight only prevents a new weighted draw. Sequential/random selection,
  // retained visitor bindings and explicit legacy Flow links can still execute
  // an active Regular Flow, so operators must deactivate it before its targets.
  // Membership is the association rule (shared Flow + mirror fallback), never `flows.campaign_id`.
  //
  // Every column is listed explicitly: `SELECT f.*, link.campaign_id AS campaign_id` produced TWO
  // columns named `campaign_id`, and SQLite resolves a duplicate name to the FIRST one — `f.*`'s
  // mirror. That silently sent both the default-Offer fallback and the reported `campaignId` back
  // through `flows.campaign_id`, so a shared Flow's per-Campaign default Offer produced no blocker
  // row and the Offer could be archived out from under live traffic (verified on real SQLite).
  return {
    sql: `WITH target(id) AS (VALUES (?)), live AS (
      SELECT f.id AS id, link.campaign_id AS campaign_id, f.state AS state,
        f.archived_at AS archived_at, f.landing_offer_mode AS landing_offer_mode,
        f.direct_url AS direct_url, f.action_type AS action_type,
        f.offer_id AS offer_id, f.landing_id AS landing_id
      FROM flows f
      JOIN (${flowCampaignLinkSql()}) link ON link.flow_id=CAST(f.id AS TEXT)
      JOIN campaigns c ON CAST(c.id AS TEXT)=link.campaign_id
      WHERE f.state='active' AND f.archived_at IS NULL AND c.state='active' AND c.archived_at IS NULL
        AND (link.linked=0 OR link.state='active')
    ), refs(campaignId,flowId) AS (
      SELECT f.campaign_id,CAST(f.id AS TEXT) FROM live f
      LEFT JOIN flow_schema_rows r ON r.flow_id=CAST(f.id AS TEXT) AND r.weight>0, target t
      WHERE f.landing_offer_mode='paired' AND COALESCE(f.direct_url,'')=''
        AND COALESCE(f.action_type,'')=''
        AND COALESCE(NULLIF(r.${column},''),NULLIF(f.${column},'')${fallback})=t.id
      UNION ALL
      SELECT f.campaign_id,CAST(f.id AS TEXT) FROM live f
      JOIN ${pool} p ON p.flow_id=CAST(f.id AS TEXT), target t
      WHERE f.landing_offer_mode='independent' AND p.weight>0 AND p.${column}=t.id
      ${campaignFallback}
    ) SELECT DISTINCT campaignId,flowId FROM refs`,
    params: [id],
  };
}

export function guardTargetLifecycle(
  q: { sql: string; params: unknown[] },
  entity: TargetEntity,
  id: string,
  onlyActiveTransition = false,
) {
  const refs = liveTargetReferences(entity, id);
  const statusColumn = entity === "offers" ? "status" : "state";
  return {
    sql: `${q.sql} AND (${onlyActiveTransition ? `${statusColumn}<>'active' OR ` : ""}NOT EXISTS (${refs.sql}))`,
    params: [...q.params, ...refs.params],
  };
}
