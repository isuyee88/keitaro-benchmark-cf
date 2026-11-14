import { buildCampaignConfig } from "./campaign-config";
import { toFlowConfig, type FlowConfig } from "./flow-config";
import { buildRuntimeSettings } from "./runtime-settings";
import { storedInboundAliases } from "./source-config";

type Row = Record<string, unknown>;
/** One primary batch captures the mutable routing graph; no KV reads or history writes. */
export async function loadLiveClickConfig(database: D1Database, campaignId: string) {
  const db = typeof database.withSession === "function" ? database.withSession("first-primary") : database;
  const scope = "flow_id IN (SELECT id FROM flows WHERE campaign_id=? AND archived_at IS NULL)";
  const poolMatches = (path: string, table: string, column: string) => `
    (SELECT COUNT(*) FROM json_each(v.payload_json,'$.${path}') j WHERE json_extract(j.value,'$.weight')>0)
      =(SELECT COUNT(*) FROM ${table} p WHERE p.flow_id=f.id AND p.weight>0)
    AND NOT EXISTS (SELECT 1 FROM json_each(v.payload_json,'$.${path}') j
      LEFT JOIN ${table} p ON p.flow_id=f.id AND p.${column}=json_extract(j.value,'$.${path === "landingPool" ? "landingId" : "offerId"}') AND p.weight>0
      WHERE json_extract(j.value,'$.weight')>0 AND
        (p.flow_id IS NULL OR p.weight<>json_extract(j.value,'$.weight') OR p.position<>json_extract(j.value,'$.position')))`;
  const results = await db.batch<Row>([
    db.prepare("SELECT * FROM campaigns WHERE id=?").bind(campaignId),
    db
      .prepare("SELECT * FROM flows WHERE campaign_id=? AND archived_at IS NULL ORDER BY created_at,id")
      .bind(campaignId),
    db.prepare(`SELECT * FROM flow_schema_rows WHERE ${scope} ORDER BY position,id`).bind(campaignId),
    db.prepare(`SELECT * FROM flow_landing_pool WHERE ${scope} ORDER BY position,id`).bind(campaignId),
    db.prepare(`SELECT * FROM flow_offer_pool WHERE ${scope} ORDER BY position,id`).bind(campaignId),
    db
      .prepare(
        `WITH current_versions AS (SELECT v.*,
      ROW_NUMBER() OVER (PARTITION BY v.flow_id ORDER BY v.created_at DESC,v.flow_version_id) AS version_rank
      FROM runtime_flow_versions v JOIN flows f ON f.id=v.flow_id
      WHERE f.campaign_id=? AND f.archived_at IS NULL AND f.landing_offer_mode='independent'
      AND json_type(v.payload_json,'$.v')='integer' AND json_extract(v.payload_json,'$.v')=1
      AND v.schema_revision=f.schema_revision
      AND json_extract(v.payload_json,'$.campaignId')=CAST(f.campaign_id AS TEXT)
      AND json_extract(v.payload_json,'$.offerSelection')=f.offer_selection
      AND ${poolMatches("landingPool", "flow_landing_pool", "landing_id")}
      AND ${poolMatches("offerPool", "flow_offer_pool", "offer_id")}
      AND NOT EXISTS (SELECT 1 FROM json_each(v.payload_json,'$.landingPool') j
        LEFT JOIN runtime_landing_versions lv ON lv.landing_id=json_extract(j.value,'$.landingId') AND lv.content_hash=json_extract(j.value,'$.landingVersionId')
        LEFT JOIN landings l ON l.id=lv.landing_id
        WHERE lv.html IS NOT l.html OR l.id IS NULL))
      SELECT flow_id,flow_version_id,schema_revision,payload_json FROM current_versions WHERE version_rank=1`,
      )
      .bind(campaignId),
    db.prepare("SELECT key,value FROM app_settings"),
    db
      .prepare("SELECT s.* FROM sources s JOIN campaigns c ON c.default_source_id=CAST(s.id AS TEXT) WHERE c.id=?")
      .bind(campaignId),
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
    const version =
      base.landingOfferMode !== "independent"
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
          });
    if (base.landingOfferMode === "independent" && base.state === "active" && !version)
      throw new Error(`Flow ${id} immutable runtime is not ready`);
    return {
      ...base,
      rows: children(2, id).map((item) => ({
        landingId: item.landing_id as string | null,
        offerId: item.offer_id as string | null,
        weight: Number(item.weight),
        position: Number(item.position),
      })),
      landingPool,
      offerPool,
      flowVersionId: version ? String(version.flow_version_id) : null,
    };
  });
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
  return {
    campaign,
    campaignConfig,
    flows,
    runtimeSettings: { ...settings, privacySnapshotConfirmed },
    sourceAliases:
      source?.status === "active" && !source.archived_at ? storedInboundAliases(source.inbound_parameters) : {},
  };
}
