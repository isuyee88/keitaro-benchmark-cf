import {
  loadFlowDeliveryVersion,
  loadLandingDeliveryVersion,
  type FlowDeliveryVersion,
} from "./runtime-delivery-versions";

/**
 * Match the complete mutable graph. Hash/schema authentication remains a separate step.
 *
 * `campaignExpr` is the Campaign the version must have been prepared for — an arbitrary SQL
 * expression (`?`, `c.id`, …) because the snapshot is keyed per Campaign. It must NOT be
 * `flows.campaign_id`: that column is a derived mirror naming one arbitrary association, so a
 * shared Flow's version for any other Campaign would never match.
 */
export function currentDeliveryVersionSql(
  flowAlias = "f",
  versionAlias = "v",
  campaignExpr = `CAST(${flowAlias}.campaign_id AS TEXT)`,
): string {
  if (![flowAlias, versionAlias].every((value) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)))
    throw new Error("Invalid delivery SQL alias");
  const f = flowAlias;
  const v = versionAlias;
  const pool = (path: string, table: string, column: string, key: string) => `
    json_type(${v}.payload_json,'$.${path}')='array'
    AND json_array_length(${v}.payload_json,'$.${path}')=(SELECT COUNT(*) FROM ${table} p WHERE p.flow_id=${f}.id AND p.weight>0)
    AND NOT EXISTS (SELECT 1 FROM json_each(${v}.payload_json,'$.${path}') j WHERE
      NOT EXISTS (SELECT 1 FROM ${table} p WHERE p.flow_id=${f}.id AND p.weight>0
        AND CAST(p.${column} AS TEXT)=json_extract(j.value,'$.${key}')
        AND p.weight=json_extract(j.value,'$.weight') AND p.position=json_extract(j.value,'$.position')))`;
  const pairs = `WITH ordered AS (
      SELECT landing_id,offer_id,weight,position,ROW_NUMBER() OVER (ORDER BY position,id)-1 AS slot
      FROM flow_schema_rows WHERE flow_id=${f}.id
    ), effective AS (
      SELECT 'row:'||slot AS row_id,COALESCE(NULLIF(landing_id,''),NULLIF(${f}.landing_id,''),'') AS landing_id,
        COALESCE(NULLIF(offer_id,''),NULLIF(${f}.offer_id,''),(SELECT NULLIF(c.default_offer_id,'') FROM campaigns c WHERE CAST(c.id AS TEXT)=${campaignExpr}),'') AS offer_id,
        weight,position FROM ordered WHERE weight>0
      UNION ALL SELECT 'fallback',COALESCE(NULLIF(${f}.landing_id,''),''),
        COALESCE(NULLIF(${f}.offer_id,''),(SELECT NULLIF(c.default_offer_id,'') FROM campaigns c WHERE CAST(c.id AS TEXT)=${campaignExpr}),''),100,0
        WHERE NOT EXISTS (SELECT 1 FROM ordered WHERE weight>0)
    ) SELECT 1 WHERE json_array_length(${v}.payload_json,'$.pairs')=(SELECT COUNT(*) FROM effective)
      AND NOT EXISTS (SELECT 1 FROM json_each(${v}.payload_json,'$.pairs') j WHERE
        NOT EXISTS (SELECT 1 FROM effective e WHERE e.row_id=json_extract(j.value,'$.rowId')
          AND CAST(e.landing_id AS TEXT)=json_extract(j.value,'$.landingId')
          AND CAST(e.offer_id AS TEXT)=json_extract(j.value,'$.offerId')
          AND e.weight=json_extract(j.value,'$.weight') AND e.position=json_extract(j.value,'$.position')))`;
  const landingRefs = `SELECT value FROM json_each(${v}.payload_json,
    CASE json_extract(${v}.payload_json,'$.mode') WHEN 'paired' THEN '$.pairs' ELSE '$.landingPool' END)`;
  return `(
    json_type(${v}.payload_json,'$.v')='integer' AND json_extract(${v}.payload_json,'$.v')=2
    AND CAST(${v}.flow_id AS TEXT)=CAST(${f}.id AS TEXT)
    AND json_extract(${v}.payload_json,'$.flowId')=CAST(${f}.id AS TEXT)
    AND json_extract(${v}.payload_json,'$.campaignId')=${campaignExpr}
    AND ${v}.schema_revision=${f}.schema_revision
    AND json_extract(${v}.payload_json,'$.schemaRevision')=${f}.schema_revision
    AND json_extract(${v}.payload_json,'$.offerSelection')=${f}.offer_selection
    AND json_extract(${v}.payload_json,'$.mode')=${f}.landing_offer_mode
    AND COALESCE(${f}.direct_url,'')='' AND COALESCE(${f}.action_type,'')=''
    AND ((json_extract(${v}.payload_json,'$.mode')='independent'
      AND ${pool("landingPool", "flow_landing_pool", "landing_id", "landingId")}
      AND ${pool("offerPool", "flow_offer_pool", "offer_id", "offerId")})
      OR (json_extract(${v}.payload_json,'$.mode')='paired'
        AND json_type(${v}.payload_json,'$.pairs')='array' AND EXISTS (${pairs})))
    AND NOT EXISTS (SELECT 1 FROM (${landingRefs}) ref
      WHERE COALESCE(json_extract(ref.value,'$.landingId'),'')<>'' AND NOT EXISTS (
        SELECT 1 FROM runtime_landing_delivery_versions lv JOIN landings l ON l.id=lv.landing_id
        WHERE CAST(lv.landing_id AS TEXT)=json_extract(ref.value,'$.landingId')
          AND lv.delivery_version_id=json_extract(ref.value,'$.landingVersionId')
          AND json_type(lv.payload_json,'$.v')='integer' AND json_extract(lv.payload_json,'$.v')=2
          AND json_extract(lv.payload_json,'$.landingId')=CAST(l.id AS TEXT)
          AND l.state='active' AND l.archived_at IS NULL
          AND ((l.type='local' AND l.url IS NULL AND json_extract(lv.payload_json,'$.delivery.kind')='local'
            AND lv.html IS l.html)
            OR (l.type='redirect' AND l.html IS NULL AND lv.html IS NULL
              AND json_extract(lv.payload_json,'$.delivery.kind')='redirect'
              AND json_extract(lv.payload_json,'$.delivery.url') IS l.url
              AND json_extract(lv.payload_json,'$.delivery.redirectType') IS l.redirect_type)
            OR (l.type='preload' AND l.html IS NULL AND lv.html IS NULL
              AND json_extract(lv.payload_json,'$.delivery.kind')='preload'
              AND json_extract(lv.payload_json,'$.delivery.url') IS l.url)
            OR (l.type='action' AND l.url IS NULL AND lv.html IS NULL
              AND json_extract(lv.payload_json,'$.delivery.kind')='action'
              AND json_extract(lv.payload_json,'$.delivery.actionType') IS l.action_type
              AND json_extract(lv.payload_json,'$.delivery.actionPayload') IS l.action_payload))
      ))
  )`;
}

/** Validate a selected immutable publication and every referenced Landing content hash. */
export async function loadAuthenticatedDeliveryVersion(
  db: Pick<D1Database, "prepare">,
  flowId: string,
  versionId: string,
): Promise<FlowDeliveryVersion | null> {
  const version = await loadFlowDeliveryVersion(db, flowId, versionId);
  if (!version) return null;
  const refs = version.mode === "paired" ? version.pairs : version.landingPool;
  const checked = new Set<string>();
  for (const ref of refs) {
    if (!ref.landingId || !ref.landingVersionId) continue;
    const key = `${ref.landingId}:${ref.landingVersionId}`;
    if (checked.has(key)) continue;
    checked.add(key);
    if (!(await loadLandingDeliveryVersion(db, ref.landingId, ref.landingVersionId)))
      throw new Error("Landing delivery publication is unavailable");
  }
  return version;
}
