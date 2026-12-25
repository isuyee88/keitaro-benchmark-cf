// flow-config.ts —— Campaign Flow management reads and compatibility KV publication.
// Public Campaign entry reads the current graph from D1 via live-click-config;
// immutable independent versions are prepared before activation, outside the KV lease.
import { FLOW_ACTION_TYPES, type FlowActionType } from "../../shared/flow-schema";
import { executeBatch, prepareStmt, queryAll, queryOne } from "../infra/db";
import { drainCampaignPublications, publishCampaignFlows } from "./flow-publication";
import { attachIndependentRuntimeVersions, type LandingPublicationEnvironment } from "./runtime-publication";
import {
  flowCampaignReferencesSql,
  flowRowColumns,
  visibleFlowIdsSql,
  flowCampaignIdsSql,
  withFlowMembership,
} from "./flow-visibility";
export { FLOW_ACTION_TYPES, type FlowActionType } from "../../shared/flow-schema";

export interface FlowConfig {
  flowId: string;
  campaignId: string | null;
  offerId: string | null;
  landingId: string | null;
  /** #101：三态 0 Regular / 1 Default / 2 Forced（对齐 Keitaro flow types 与 D1 CHECK (0,1,2)）。 */
  isDefault: 0 | 1 | 2;
  state: string; // active | inactive
  filters: string | null; // JSON 文本；null/空 = 不过滤
  weight: number; // 相对权重；0 = 不参与轮换
  position: number; // 稳定排序位
  /** #107：Collect clicks（streams.html）——false 时该 flow 被选中仍 302/LP，但不写 AE 统计。
   *  旧 KV 快照无该字段 → undefined，点击侧按 true 回退（回归不破）。 */
  collectClicks?: boolean;
  /** #104-S1：多行 rotation 行（Keitaro streams.html「Schema」）。行 offer/landing 缺省时
   *  点击侧回退 flow 顶层的 offerId/landingId。旧快照无字段 → undefined，按无行回退。 */
  rows?: { landingId: string | null; offerId: string | null; weight: number; position: number }[];
  /** #104-S2：Direct URL schema——非空时点击侧直接 302 该 URL（带 token），完全取代 offer 决策。
   *  旧快照/旧库无字段 → undefined/null，回退 offer 链（回归不破）。 */
  directUrl?: string | null;
  /** #104-S3：Action schema——非 null 时完全取代 offer 决策：show_text/show_html → 写 AE +
   *  200 payload；show_404 → 404；do_nothing → 200 空体。后两者不写 AE（404 不计数口径）。
   *  旧快照/旧库无字段 → undefined/null，回退 offer 链（回归不破）。 */
  actionType?: FlowActionType | null;
  actionPayload?: string | null;
  /** #138：Offer selection 时机（0030 列）。旧快照无字段 → undefined → before_click
   *  （现状语义，回归不破）；after_click 引擎接线挂 #108 PR-2（LP 出站时再选 offer）。 */
  offerSelection?: "before_click" | "after_click";
  /** Missing historical mode is paired; preserve invalid modes so runtime can fail closed. */
  landingOfferMode?: string | null;
  schemaRevision?: string;
  runtimeRevision?: string;
  /** Actual persisted creation boundary, used by permanent click coverage checks. */
  createdAt?: string;
  /** Content hash published after the complete immutable Landing/Flow history is durable. */
  flowVersionId?: string | null;
  flowDeliveryVersion?: 1 | 2;
  landingPool?: { landingId: string; weight: number; position: number }[];
  offerPool?: { offerId: string; weight: number; position: number }[];
  /** Flow 级自定义 Bot UA 字面规则（JSON 文本数组，每项 { pattern, enabled, comment }）；
   *  null/undefined/空 = 无自定义模式，只用全局判定。 */
  customBotUaPatterns?: string | null;
  /** 收藏 Flow 标记（is_favourite=1，如全站 Bot 防护 Flow）：供 livecfg:v3 提取为独立 SharedFlowBlockV3 共享块。 */
  isFavourite?: boolean;
}

export function campaignFlowsKey(campaignId: string): string {
  return `flows:${campaignId}`;
}

/** Flow 默认档位（#101 三态）：1=Default、2=Forced，界外收敛 0=Regular 并记录结构化告警（#1746 C3-14）。 */
function flowDefaultKind(raw: unknown, flowId?: unknown): 0 | 1 | 2 {
  const n = Number(raw ?? 0);
  if (n === 0 || n === 1 || n === 2) return n;
  console.warn({ event: "flow_config_invalid_enum", field: "is_default", flowId: String(flowId ?? ""), raw });
  return 0;
}

/** #138 landing_offer_mode：undefined→paired、null→null、其它→字符串。 */
function pickLandingOfferMode(raw: unknown): "paired" | null | string {
  if (raw === undefined) return "paired";
  return raw === null ? null : String(raw);
}

/** #104-S3 action_type：界外值收敛 null 并记录结构化告警（#1746 C3-14）。 */
function flowActionTypeOf(raw: unknown, flowId?: unknown): FlowConfig["actionType"] | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (FLOW_ACTION_TYPES.includes(raw as FlowActionType)) return raw as FlowConfig["actionType"];
  console.warn({ event: "flow_config_invalid_enum", field: "action_type", flowId: String(flowId ?? ""), raw });
  return null;
}

/** 可空字符串直传（D1 NULL → null）。 */
function optString(raw: unknown): string | null {
  return raw == null ? null : String(raw);
}

export function toFlowConfig(row: Record<string, unknown>): FlowConfig {
  return {
    flowId: String(row.id ?? ""),
    campaignId: optString(row.campaign_id),
    offerId: optString(row.offer_id),
    landingId: optString(row.landing_id),
    isDefault: flowDefaultKind(row.is_default, row.id),
    state: String(row.state ?? "active"),
    filters: optString(row.filters),
    weight: Number(row.weight ?? 100),
    position: Number(row.position ?? 0),
    // #107：D1 列 0016 collect_clicks INTEGER DEFAULT 1；界外/缺失按 1（采集）收敛。
    collectClicks: Number(row.collect_clicks ?? 1) !== 0,
    // #104-S2：D1 列 0026 direct_url；空串/缺失归一 null（点击侧按无 direct 处理）。
    directUrl: (row.direct_url as string | null) || null,
    // #104-S3：D1 列 0027；action_payload 透传，界外 action_type 收敛 null（防御脏数据）。
    actionType: flowActionTypeOf(row.action_type, row.id),
    actionPayload: optString(row.action_payload),
    // #138：0030 列；界外值收敛 before_click（防御脏数据，与 zod 口径一致）。
    offerSelection: row.offer_selection === "after_click" ? "after_click" : "before_click",
    landingOfferMode: pickLandingOfferMode(row.landing_offer_mode),
    schemaRevision: String(row.schema_revision ?? "legacy"),
    runtimeRevision: String(row.runtime_revision ?? "legacy"),
    ...(typeof row.custom_bot_ua_patterns === "string" && row.custom_bot_ua_patterns !== ""
      ? { customBotUaPatterns: row.custom_bot_ua_patterns }
      : {}),
    ...(Number(row.is_favourite) === 1 ? { isFavourite: true } : {}),
    ...(typeof row.created_at === "string" ? { createdAt: row.created_at } : {}),
  };
}

/** Read the complete schema before publishing a new snapshot; read failures keep the old KV value. */
export async function loadFlowDetail(db: D1Database, flowId: string): Promise<Record<string, unknown> | null> {
  const results = await executeBatch<Record<string, unknown>>(db, [
    prepareStmt(
      db,
      `SELECT *, ${flowCampaignIdsSql()} AS campaign_ids FROM flows WHERE id = ? AND archived_at IS NULL`,
      [flowId],
    ),
    prepareStmt(
      db,
      "SELECT landing_id, offer_id, weight, position FROM flow_schema_rows WHERE flow_id = ? ORDER BY position ASC, id ASC",
      [flowId],
    ),
    prepareStmt(
      db,
      "SELECT landing_id, weight, position FROM flow_landing_pool WHERE flow_id = ? ORDER BY position ASC, id ASC",
      [flowId],
    ),
    prepareStmt(
      db,
      "SELECT offer_id, weight, position FROM flow_offer_pool WHERE flow_id = ? ORDER BY position ASC, id ASC",
      [flowId],
    ),
  ]);
  const row = results[0].results?.[0];
  if (!row) return null;
  return {
    ...withFlowMembership(row),
    id: String(row.id),
    schema_rows: results[1].results ?? [],
    landing_pool: (results[2].results ?? []).map((r) => ({ ...r, landing_id: String(r.landing_id) })),
    offer_pool: (results[3].results ?? []).map((r) => ({ ...r, offer_id: String(r.offer_id) })),
  };
}

type SnapshotBatchResults = Array<{ results?: Record<string, unknown>[] }>;

/** 快照完整读取批次：父行 + 三类子表 + Landing 内容 + Campaign 默认 Offer（同一读事务）。 */
function flowSnapshotStatements(db: D1Database, campaignId: string, visibleFlows: string): D1PreparedStatement[] {
  return [
    prepareStmt(
      db,
      // Same duplicate-column argument as live-click-config.ts: every column explicit, routing
      // fields from the association, no `f.*` shadowing the COALESCE aliases.
      `SELECT ${flowRowColumns()}
         FROM flows f
         LEFT JOIN campaign_flows cf ON cf.flow_id = f.id AND cf.campaign_id = ?
         WHERE f.id IN ${visibleFlows}
         ORDER BY f.created_at ASC, f.id ASC`,
      [campaignId, campaignId, campaignId],
    ),
    prepareStmt(
      db,
      `SELECT flow_id, landing_id, offer_id, weight, position FROM flow_schema_rows
         WHERE flow_id IN ${visibleFlows} ORDER BY position, id`,
      [campaignId, campaignId],
    ),
    prepareStmt(
      db,
      `SELECT flow_id, landing_id, weight, position FROM flow_landing_pool
         WHERE flow_id IN ${visibleFlows} ORDER BY position, id`,
      [campaignId, campaignId],
    ),
    prepareStmt(
      db,
      `SELECT flow_id, offer_id, weight, position FROM flow_offer_pool
         WHERE flow_id IN ${visibleFlows} ORDER BY position, id`,
      [campaignId, campaignId],
    ),
    prepareStmt(
      db,
      `SELECT id, html,type,url,redirect_type FROM landings WHERE archived_at IS NULL AND state <> 'archived'
      AND (id IN (SELECT landing_id FROM flow_landing_pool WHERE flow_id IN ${visibleFlows})
        OR id IN (SELECT landing_id FROM flow_schema_rows WHERE flow_id IN ${visibleFlows})
        OR id IN (SELECT landing_id FROM flows WHERE id IN ${visibleFlows}))`,
      [campaignId, campaignId, campaignId, campaignId, campaignId, campaignId],
    ),
    prepareStmt(db, "SELECT default_offer_id FROM campaigns WHERE id=?", [campaignId]),
  ];
}

/** 把批次结果投影为带子行/池的 Flow 快照行。 */
function projectFlowSnapshot(results: SnapshotBatchResults, campaignId: string) {
  const children = (i: number, id: string) => (results[i].results ?? []).filter((r) => String(r.flow_id) === id);
  return (results[0].results ?? []).map((r) => {
    const id = String(r.id);
    const rows = children(1, id).map((row) => ({
      landingId: (row.landing_id as string | null) ?? null,
      offerId: (row.offer_id as string | null) ?? null,
      weight: Number(row.weight),
      position: Number(row.position),
    }));
    return {
      ...toFlowConfig(r),
      campaignId,
      rows: rows.length ? rows : undefined,
      landingPool: children(2, id).map((row) => ({
        landingId: String(row.landing_id),
        weight: Number(row.weight),
        position: Number(row.position),
      })),
      offerPool: children(3, id).map((row) => ({
        offerId: String(row.offer_id),
        weight: Number(row.weight),
        position: Number(row.position),
      })),
    };
  });
}

/** Only the shared publication lease may call this complete-snapshot writer. */
async function writeCampaignFlowSnapshot(
  kv: KVNamespace,
  db: D1Database,
  campaignId: string,
  environment: LandingPublicationEnvironment = {},
): Promise<void> {
  const key = campaignFlowsKey(campaignId);
  const suppressed = await queryOne<{ suppressed: unknown }>(
    db,
    "SELECT suppressed FROM flow_campaign_publications WHERE campaign_id = ?",
    [campaignId],
  );
  if (Number(suppressed?.suppressed ?? 0) === 1) {
    await kv.delete(key);
    return;
  }
  // Shared flows come from campaign_flows; the legacy mirror column still resolves only while the
  // Flow has no association at all (see flow-visibility.ts for the full rule).
  // One D1 read transaction prevents old parent revisions from being paired with new children.
  const results = await executeBatch<Record<string, unknown>>(
    db,
    flowSnapshotStatements(db, campaignId, visibleFlowIdsSql),
  );
  const flows = projectFlowSnapshot(results as SnapshotBatchResults, campaignId);
  if (flows.length === 0) {
    await kv.delete(key);
    return;
  }
  const published = await attachIndependentRuntimeVersions(
    db,
    flows,
    (results[4].results ?? []) as { id: unknown; html: unknown }[],
    String(results[5].results?.[0]?.default_offer_id || ""),
    environment,
  );
  await kv.put(key, JSON.stringify(published));
}

/** Landing edits change content hashes even when the Flow edit revision stays the same. */
export async function syncLandingFlowVersions(
  kv: KVNamespace | undefined,
  db: D1Database,
  landingId: string,
  environment: LandingPublicationEnvironment = {},
) {
  if (!kv) return;
  // Shared Flows reach a Landing through the association, not the mirror column; a legacy row
  // still counts while it has no association at all (see flow-visibility.ts).
  const referenced = await queryAll<{ id: string }>(
    db,
    `SELECT f.id FROM flows f
       WHERE f.archived_at IS NULL
         AND (f.landing_id = ?
           OR EXISTS (SELECT 1 FROM flow_landing_pool p WHERE p.flow_id = f.id AND p.landing_id = ?)
           OR EXISTS (SELECT 1 FROM flow_schema_rows r WHERE r.flow_id = f.id AND r.landing_id = ?))`,
    [landingId, landingId, landingId],
  );
  const flowIds = referenced.map((row) => String(row.id));
  if (flowIds.length === 0) return;
  const found: string[] = [];
  // flowCampaignReferencesSql repeats the placeholder list twice (association branch + legacy
  // branch), so a 99-id chunk would bind 198 parameters — over the D1 cap of 100.
  const CHUNK = 49;
  for (let offset = 0; offset < flowIds.length; offset += CHUNK) {
    const chunk = flowIds.slice(offset, offset + CHUNK);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = await queryAll<{ campaign_id: string | null }>(db, flowCampaignReferencesSql(placeholders), [
      ...chunk,
      ...chunk,
    ]);
    found.push(...rows.map((row) => String(row.campaign_id ?? "")).filter(Boolean));
  }
  let failed = false;
  for (const campaignId of [...new Set(found)]) {
    try {
      await syncCampaignFlows(kv, db, campaignId, environment);
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error("Landing runtime publication pending");
}

/** Admin, archive and Monitoring writes all leave durable repair work until the snapshot is acknowledged. */
export async function syncCampaignFlows(
  kv: KVNamespace | undefined,
  db: D1Database | undefined,
  campaignId: string | null | undefined,
  environment: LandingPublicationEnvironment = {},
): Promise<boolean> {
  if (!kv || !db || !campaignId) return false;
  return publishCampaignFlows(db, campaignId, (id) => writeCampaignFlowSnapshot(kv, db, id, environment));
}

export async function drainCampaignFlowPublications(
  kv: KVNamespace | undefined,
  db: D1Database,
  options: { limit?: number; environment?: LandingPublicationEnvironment } = {},
) {
  if (!kv) return { attempted: 0, published: 0 };
  return drainCampaignPublications(db, (id) => writeCampaignFlowSnapshot(kv, db, id, options.environment), options);
}

export async function removeCampaignFlows(
  kv: KVNamespace | undefined,
  db: D1Database,
  campaignId: string | null | undefined,
): Promise<boolean> {
  return syncCampaignFlows(kv, db, campaignId);
}
