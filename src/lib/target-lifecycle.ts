type TargetEntity = "offers" | "landings";

/** Same bound query supplies both the UPDATE predicate and human-readable blocker IDs. */
export function liveTargetReferences(entity: TargetEntity, id: string) {
  const column = entity === "offers" ? "offer_id" : "landing_id";
  const fallback = entity === "offers" ? ", NULLIF(c.default_offer_id,'')" : "";
  const pool = entity === "offers" ? "flow_offer_pool" : "flow_landing_pool";
  const campaignFallback =
    entity === "offers"
      ? `
    UNION ALL
    SELECT CAST(c.id AS TEXT), '' FROM campaigns c, target t
    WHERE c.state='active' AND c.archived_at IS NULL AND c.default_offer_id=t.id
      AND NOT EXISTS (SELECT 1 FROM flows f WHERE f.campaign_id=CAST(c.id AS TEXT)
        AND f.state='active' AND f.archived_at IS NULL AND f.is_default=1)
      AND NOT EXISTS (SELECT 1 FROM flows f WHERE f.campaign_id=CAST(c.id AS TEXT)
        AND f.state='active' AND f.archived_at IS NULL AND f.is_default=2
        AND (f.filters IS NULL OR f.filters IN ('','[]','{}')))
  `
      : "";
  // Zero weight only prevents a new weighted draw. Sequential/random selection,
  // retained visitor bindings and explicit legacy Flow links can still execute
  // an active Regular Flow, so operators must deactivate it before its targets.
  return {
    sql: `WITH target(id) AS (VALUES (?)), live AS (
      SELECT f.* FROM flows f JOIN campaigns c ON c.id=f.campaign_id
      WHERE f.state='active' AND f.archived_at IS NULL AND c.state='active' AND c.archived_at IS NULL
    ), refs(campaignId,flowId) AS (
      SELECT CAST(c.id AS TEXT),CAST(f.id AS TEXT) FROM live f
      JOIN campaigns c ON c.id=f.campaign_id
      LEFT JOIN flow_schema_rows r ON r.flow_id=CAST(f.id AS TEXT) AND r.weight>0, target t
      WHERE f.landing_offer_mode='paired' AND COALESCE(f.direct_url,'')=''
        AND COALESCE(f.action_type,'')=''
        AND COALESCE(NULLIF(r.${column},''),NULLIF(f.${column},'')${fallback})=t.id
      UNION ALL
      SELECT CAST(f.campaign_id AS TEXT),CAST(f.id AS TEXT) FROM live f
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
