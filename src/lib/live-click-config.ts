import { buildCampaignConfig } from "./campaign-config";
import { normalizeRedirectType, type OfferRedirectType } from "./click-response";
import { routingUaRules } from "../../shared/bot-ua";
import { toFlowConfig, type FlowConfig } from "./flow-config";
import { parseNetworkOfferParameters, type NetworkOfferParameter } from "./network-offer-parameters";
import { offerLandingMetadata, type OfferLandingMetadata } from "./offer-landing-metadata";
import { buildRuntimeSettings } from "./runtime-settings";
import { storedInboundAliases } from "./source-config";
import { currentDeliveryVersionSql, loadAuthenticatedDeliveryVersion } from "./delivery-version-match";
import { executeBatch, hotPathSession, prepareStmt, type HotPathReadMode } from "../infra/db";
import { flowRowColumns, visibleFlowIdsSql } from "./flow-visibility";

type Row = Record<string, unknown>;

/** #perf：无 Cap（conversion_cap_enabled=0）的活跃 Offer 内联快照，点击热路径 0 KV / 0 Cache / 0 D1 直接放行。 */
export type UncappedOfferSnapshot = OfferLandingMetadata & {
  offerId: string;
  url: string;
  status: string;
  redirectType: OfferRedirectType;
  networkOfferParameters?: NetworkOfferParameter[];
};

/**
 * Campaign-scoped Flow membership comes from the one shared rule in `flow-visibility.ts`, so the
 * click hot path, the published KV snapshot (`flow-config.ts`), the admin list (`entities.ts`) and
 * cache invalidation (`live-config-cache.ts`) cannot drift apart.
 */
const visibleFlowIds = visibleFlowIdsSql;

/**
 * One primary batch captures the mutable routing graph; no KV reads or history writes.
 * Per-Campaign routing fields come from the association when present, so the same shared Flow
 * can be Default in one Campaign and Regular (or inactive) in another.
 */
export async function loadLiveClickConfig(
  database: D1Database,
  campaignId: string,
  readMode: HotPathReadMode = "replica",
) {
  // 点击热路径读允许就近副本（见 hot-path-session.ts）；管理端/一致性敏感路径仍走主库。
  const db = hotPathSession(database, readMode);
  const poolMatches = (path: string, table: string, column: string) => `
    (SELECT COUNT(*) FROM json_each(v.payload_json,'$.${path}') j WHERE json_extract(j.value,'$.weight')>0)
      =(SELECT COUNT(*) FROM ${table} p WHERE p.flow_id=f.id AND p.weight>0)
    AND NOT EXISTS (SELECT 1 FROM json_each(v.payload_json,'$.${path}') j
      LEFT JOIN ${table} p ON p.flow_id=f.id AND p.${column}=json_extract(j.value,'$.${path === "landingPool" ? "landingId" : "offerId"}') AND p.weight>0
      WHERE json_extract(j.value,'$.weight')>0 AND
        (p.flow_id IS NULL OR p.weight<>json_extract(j.value,'$.weight') OR p.position<>json_extract(j.value,'$.position')))`;
  // 原子快照需真实 D1 batch；测试桩未实现 batch 时早抛，避免逐条探测污染调用记录。
  if (typeof db.batch !== "function") throw new Error("Live routing storage batch unavailable");
  const results = await executeBatch<Row>(db, [
    prepareStmt(db, "SELECT * FROM campaigns WHERE id=?", [campaignId]),
    prepareStmt(
      db,
      // flowRowColumns() lists every flows column explicitly and takes the five routing columns
      // from the association. A `SELECT f.*, COALESCE(...) AS weight …` shape here duplicated
      // five column names; a bare duplicate name resolves to the FIRST occurrence at SQL level
      // (the mirror), so per-Campaign overrides could silently lose to the Flow row.
      `SELECT ${flowRowColumns()}
         FROM flows f
         LEFT JOIN campaign_flows cf ON cf.flow_id = f.id AND cf.campaign_id = ?
         WHERE f.id IN ${visibleFlowIds}
         ORDER BY f.created_at, f.id`,
      [campaignId, campaignId, campaignId],
    ),
    prepareStmt(db, `SELECT * FROM flow_schema_rows WHERE flow_id IN ${visibleFlowIds} ORDER BY position,id`, [
      campaignId,
      campaignId,
    ]),
    prepareStmt(db, `SELECT * FROM flow_landing_pool WHERE flow_id IN ${visibleFlowIds} ORDER BY position,id`, [
      campaignId,
      campaignId,
    ]),
    prepareStmt(db, `SELECT * FROM flow_offer_pool WHERE flow_id IN ${visibleFlowIds} ORDER BY position,id`, [
      campaignId,
      campaignId,
    ]),
    prepareStmt(
      db,
      `WITH current_versions AS (SELECT v.*,
      ROW_NUMBER() OVER (PARTITION BY v.flow_id ORDER BY v.created_at DESC,v.flow_version_id) AS version_rank
      FROM runtime_flow_versions v JOIN flows f ON f.id=v.flow_id
      WHERE f.id IN ${visibleFlowIds} AND f.landing_offer_mode='independent'
      AND json_type(v.payload_json,'$.v')='integer' AND json_extract(v.payload_json,'$.v')=1
      AND v.schema_revision=f.schema_revision
      AND json_extract(v.payload_json,'$.campaignId')=?
      AND json_extract(v.payload_json,'$.offerSelection')=f.offer_selection
      AND ${poolMatches("landingPool", "flow_landing_pool", "landing_id")}
      AND ${poolMatches("offerPool", "flow_offer_pool", "offer_id")}
      AND NOT EXISTS (SELECT 1 FROM json_each(v.payload_json,'$.landingPool') j
        LEFT JOIN runtime_landing_versions lv ON lv.landing_id=json_extract(j.value,'$.landingId') AND lv.content_hash=json_extract(j.value,'$.landingVersionId')
        LEFT JOIN landings l ON l.id=lv.landing_id
        WHERE lv.html IS NOT l.html OR l.id IS NULL OR l.type<>'local' OR l.url IS NOT NULL OR l.state<>'active' OR l.archived_at IS NOT NULL))
      SELECT flow_id,flow_version_id,schema_revision,payload_json FROM current_versions WHERE version_rank=1`,
      [campaignId, campaignId, campaignId],
    ),
    prepareStmt(db, "SELECT key,value FROM app_settings"),
    prepareStmt(
      db,
      "SELECT s.* FROM sources s JOIN campaigns c ON c.default_source_id=CAST(s.id AS TEXT) WHERE c.id=?",
      [campaignId],
    ),
    prepareStmt(
      db,
      `WITH current_versions AS (SELECT v.*,ROW_NUMBER() OVER (PARTITION BY v.flow_id ORDER BY v.created_at DESC,v.flow_version_id) version_rank
      FROM runtime_flow_versions v JOIN flows f ON f.id=v.flow_id WHERE f.id IN ${visibleFlowIds} AND ${currentDeliveryVersionSql("f", "v", "?")})
      SELECT flow_id,flow_version_id,payload_json FROM current_versions WHERE version_rank=1`,
      // 5 binds: 2 for ${visibleFlowIds}, then 3 inside currentDeliveryVersionSql — the payload's
      // `campaignId` plus the two per-Campaign default-Offer fallbacks in its `pairs` CTE.
      [campaignId, campaignId, campaignId, campaignId, campaignId],
    ),
    prepareStmt(
      db,
      `SELECT f.id, EXISTS (SELECT 1 FROM runtime_flow_versions v WHERE v.flow_id=f.id
        AND json_type(v.payload_json,'$.v')='integer' AND json_extract(v.payload_json,'$.v')=2) AS had_delivery_version,
        ((NOT EXISTS (SELECT 1 FROM flow_schema_rows WHERE flow_id=f.id AND weight>0)
          AND NULLIF(f.landing_id,'') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM landings l WHERE l.id=f.landing_id
            AND l.type='local' AND l.url IS NULL AND l.state='active' AND l.archived_at IS NULL))
          OR EXISTS (SELECT 1 FROM flow_schema_rows r LEFT JOIN landings l
            ON l.id=COALESCE(NULLIF(r.landing_id,''),f.landing_id)
            AND l.type='local' AND l.url IS NULL AND l.state='active' AND l.archived_at IS NULL
            WHERE r.flow_id=f.id AND r.weight>0
              AND NULLIF(COALESCE(NULLIF(r.landing_id,''),f.landing_id),'') IS NOT NULL
              AND l.id IS NULL)) AS has_nonlegacy_landing
      FROM flows f WHERE f.id IN ${visibleFlowIds} AND f.landing_offer_mode='paired'
      AND COALESCE(f.direct_url,'')='' AND COALESCE(f.action_type,'')='' AND (f.offer_selection='after_click'
        OR EXISTS (SELECT 1 FROM landings l WHERE l.type IN ('redirect','preload','action') AND (
          (NOT EXISTS (SELECT 1 FROM flow_schema_rows WHERE flow_id=f.id AND weight>0) AND l.id=f.landing_id)
          OR EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id=f.id AND r.weight>0 AND l.id=COALESCE(NULLIF(r.landing_id,''),f.landing_id)))))`,
      [campaignId, campaignId],
    ),
    prepareStmt(
      db,
      `SELECT id FROM landings WHERE state='active' AND archived_at IS NULL
         AND id IN (
           SELECT DISTINCT NULLIF(landing_id,'') FROM flows WHERE id IN ${visibleFlowIds}
           UNION SELECT DISTINCT NULLIF(landing_id,'') FROM flow_schema_rows WHERE flow_id IN ${visibleFlowIds}
         )`,
      [campaignId, campaignId, campaignId, campaignId],
    ),
    prepareStmt(
      db,
      `SELECT o.id, o.url, o.status, o.redirect_type, o.conversion_cap_enabled, o.name, o.values_json,
              n.offer_parameters AS network_offer_parameters
         FROM offers o
         LEFT JOIN networks n ON n.id = o.network_id AND n.status = 'active' AND n.archived_at IS NULL
        WHERE o.status = 'active' AND o.archived_at IS NULL
          AND o.id IN (
            SELECT NULLIF(default_offer_id,'') FROM campaigns WHERE id=?
            UNION SELECT DISTINCT NULLIF(offer_id,'') FROM flows WHERE id IN ${visibleFlowIds}
            UNION SELECT DISTINCT NULLIF(offer_id,'') FROM flow_schema_rows WHERE flow_id IN ${visibleFlowIds}
          )`,
      [campaignId, campaignId, campaignId, campaignId, campaignId],
    ),
  ]);
  if (results.some((result) => !result.success)) throw new Error("Live routing storage unavailable");
  const campaign = results[0].results?.[0];
  if (!campaign || campaign.state !== "active" || campaign.archived_at !== null) return null;
  const campaignConfig = buildCampaignConfig({ ...campaign, id: String(campaign.id) });
  if (!campaignConfig) throw new Error("Live Campaign configuration unavailable");
  const children = (index: number, flowId: string) =>
    (results[index].results ?? []).filter((row) => String(row.flow_id) === flowId);
  const pool = (index: number, flowId: string, key: string) =>
    children(index, flowId).map((row) => ({
      [key]: String(row[index === 3 ? "landing_id" : "offer_id"]),
      weight: Number(row.weight),
      position: Number(row.position),
    }));
  const canonicalPool = (value: Row[], key: string) =>
    JSON.stringify(
      value
        .filter((row) => Number(row.weight) > 0)
        .map((row) => [row[key], Number(row.weight), Number(row.position)])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
  const flows: FlowConfig[] = (results[1].results ?? []).map((row) => {
    const id = String(row.id);
    const landingPool = pool(3, id, "landingId") as unknown as NonNullable<FlowConfig["landingPool"]>;
    const offerPool = pool(4, id, "offerId") as unknown as NonNullable<FlowConfig["offerPool"]>;
    const base = toFlowConfig(row);
    const delivery = (results[8].results ?? []).find((item) => String(item.flow_id) === id);
    const version =
      delivery ??
      (base.landingOfferMode !== "independent"
        ? null
        : (results[5].results ?? []).find((item) => {
            if (String(item.flow_id) !== id) return false;
            const payload = JSON.parse(String(item.payload_json)) as Row;
            return (
              payload.campaignId === campaignId &&
              payload.offerSelection === base.offerSelection &&
              canonicalPool(payload.landingPool as Row[], "landingId") ===
                canonicalPool(landingPool as unknown as Row[], "landingId") &&
              canonicalPool(payload.offerPool as Row[], "offerId") ===
                canonicalPool(offerPool as unknown as Row[], "offerId")
            );
          }));
    const pairedRequirement = (results[9].results ?? []).find((item) => String(item.id) === id);
    // The reader rollout cannot upgrade an old local After Flow by itself. Once
    // a v2 version has existed, however, a mismatch must never downgrade it.
    const requiresPairedVersion =
      pairedRequirement &&
      (Number(pairedRequirement.had_delivery_version) === 1 || Number(pairedRequirement.has_nonlegacy_landing) === 1);
    if ((base.landingOfferMode === "independent" || requiresPairedVersion) && base.state === "active" && !version)
      throw new Error(`Flow ${id} immutable runtime is not ready`);
    return {
      ...base,
      campaignId,
      rows: children(2, id).map((item) => ({
        landingId: item.landing_id as string | null,
        offerId: item.offer_id as string | null,
        weight: Number(item.weight),
        position: Number(item.position),
      })),
      landingPool,
      offerPool,
      flowVersionId: version ? String(version.flow_version_id) : null,
      ...(delivery ? { flowDeliveryVersion: 2 as const } : {}),
    };
  });
  for (const flow of flows) {
    if (
      flow.flowDeliveryVersion === 2 &&
      !(await loadAuthenticatedDeliveryVersion(db, flow.flowId, flow.flowVersionId!))
    )
      throw new Error(`Flow ${flow.flowId} delivery publication is unavailable`);
  }
  const settingsRows = (results[6].results ?? []).map((row) => ({ key: String(row.key), value: String(row.value) }));
  const settings = buildRuntimeSettings(settingsRows);
  let privacySnapshotConfirmed = false;
  try {
    const stored = JSON.parse(settingsRows.find((row) => row.key === "privacy")?.value ?? "null");
    privacySnapshotConfirmed = typeof stored?.allowCollectingData === "boolean";
  } catch {
    /* Invalid stored privacy settings cannot authorize raw context capture. */
  }
  const source = results[7].results?.[0];
  // #perf：随 LiveConfig 一次 batch 缓存 paired 候选可用性集合，热路径 0ms 内存过滤，消除每次点击的 D1 batch。
  const checkedLandingIds = new Set<string>();
  const checkedOfferIds = new Set<string>();
  if (campaign.default_offer_id) checkedOfferIds.add(String(campaign.default_offer_id));
  for (const flow of flows) {
    if (flow.landingId) checkedLandingIds.add(flow.landingId);
    if (flow.offerId) checkedOfferIds.add(flow.offerId);
    for (const row of flow.rows ?? []) {
      if (row.landingId) checkedLandingIds.add(row.landingId);
      if (row.offerId) checkedOfferIds.add(row.offerId);
    }
  }
  const activeLandingIds = (results[10]?.results ?? []).map((row) => String(row.id));
  const offerRows = (results[11]?.results ?? []) as Row[];
  const activeOfferIds = offerRows.map((row) => String(row.id));
  const uncappedOffers: Record<string, UncappedOfferSnapshot> = {};
  for (const row of offerRows) {
    if (Number(row.conversion_cap_enabled) === 1) continue;
    const offerId = String(row.id);
    if (typeof row.url !== "string" || !row.url) continue;
    uncappedOffers[offerId] = {
      ...offerLandingMetadata({
        name: typeof row.name === "string" ? row.name : undefined,
        values_json: typeof row.values_json === "string" ? row.values_json : null,
      }),
      offerId,
      url: row.url,
      status: typeof row.status === "string" ? row.status : "active",
      redirectType: normalizeRedirectType(typeof row.redirect_type === "string" ? row.redirect_type : undefined),
      networkOfferParameters: parseNetworkOfferParameters(
        typeof row.network_offer_parameters === "string" ? row.network_offer_parameters : null,
      ),
    };
  }
  return {
    campaign,
    campaignConfig,
    flows,
    runtimeSettings: {
      ...settings,
      bots: { ...settings.bots, uaRules: routingUaRules(settings.bots.uaRules) },
      privacySnapshotConfirmed,
    },
    sourceAliases:
      source?.status === "active" && !source.archived_at ? storedInboundAliases(source.inbound_parameters) : {},
    pairedEligibility: {
      activeLandingIds,
      activeOfferIds,
      checkedLandingIds: [...checkedLandingIds],
      checkedOfferIds: [...checkedOfferIds],
    },
    uncappedOffers,
  };
}
