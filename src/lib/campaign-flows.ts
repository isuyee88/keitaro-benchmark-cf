import type { D1Database } from "@cloudflare/workers-types";

/** Campaign-scoped routing fields for a shared Flow. */
export interface CampaignFlowPatch {
  weight?: number;
  position?: number;
  is_default?: 0 | 1 | 2;
  state?: "active" | "inactive";
  collect_clicks?: 0 | 1;
}

export interface CampaignFlowLink extends CampaignFlowPatch {
  campaignId: string;
  flowId: string;
}

export type CampaignFlowWriteResult =
  { ok: true } | { ok: false; reason: "not_found" } | { ok: false; reason: "conflict"; field: "default" | "forced" };

const ID = /^[1-9]\d{0,18}$/;
const PATCH_FIELDS = ["weight", "position", "is_default", "state", "collect_clicks"] as const;
const MAX_IDS_PER_QUERY = 99;

const ids = (values: Iterable<string>) => [
  ...new Set([...values].filter((value) => typeof value === "string" && ID.test(value))),
];

function chunks<T>(values: T[], size = MAX_IDS_PER_QUERY): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
  return out;
}

/**
 * Re-runnable backfill for legacy rows created while shared creation rolls out.
 * All rows attach as Regular first, then the newest Default/Forced per Campaign is promoted.
 * A single INSERT SELECT cannot see its own new rows, so promotion must run afterwards.
 */
export async function backfillCampaignFlows(db: D1Database): Promise<number> {
  const attached = await db
    .prepare(
      `INSERT INTO campaign_flows (campaign_id, flow_id, weight, position, is_default, state, collect_clicks, created_at, updated_at)
       SELECT campaign_id, id, weight, position, 0, state, collect_clicks, created_at, updated_at
       FROM flows
       WHERE campaign_id IS NOT NULL AND campaign_id <> ''
       ON CONFLICT(campaign_id, flow_id) DO NOTHING`,
    )
    .run();
  for (const kind of [1, 2] as const) {
    await db
      .prepare(
        `UPDATE campaign_flows
         SET is_default = ${kind}
         WHERE is_default = 0
           AND flow_id = (
             SELECT f.id FROM flows f
             WHERE f.campaign_id = campaign_flows.campaign_id AND f.is_default = ${kind}
             ORDER BY f.updated_at DESC, f.id DESC LIMIT 1
           )
           AND NOT EXISTS (
             SELECT 1 FROM campaign_flows existing
             WHERE existing.campaign_id = campaign_flows.campaign_id AND existing.is_default = ${kind}
           )`,
      )
      .run();
  }
  return Number(attached.meta?.changes ?? 0);
}

export async function listCampaignFlowIds(db: D1Database, campaignId: string): Promise<string[]> {
  if (!ID.test(campaignId)) return [];
  const result = await db
    .prepare("SELECT flow_id FROM campaign_flows WHERE campaign_id = ? ORDER BY position ASC, flow_id ASC")
    .bind(campaignId)
    .all<{ flow_id: unknown }>();
  return (result.results ?? []).map((row) => String(row.flow_id));
}

export async function listFlowCampaigns(db: D1Database, flowId: string): Promise<string[]> {
  if (!ID.test(flowId)) return [];
  const result = await db
    .prepare("SELECT campaign_id FROM campaign_flows WHERE flow_id = ? ORDER BY campaign_id ASC")
    .bind(flowId)
    .all<{ campaign_id: unknown }>();
  return (result.results ?? []).map((row) => String(row.campaign_id));
}

export async function countFlowCampaigns(db: D1Database, flowId: string): Promise<number> {
  if (!ID.test(flowId)) return 0;
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM campaign_flows WHERE flow_id = ?")
    .bind(flowId)
    .first<{ n: unknown }>();
  return Number(row?.n ?? 0);
}

async function activeIds(db: D1Database, table: "campaigns" | "flows", values: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (const chunk of chunks(values)) {
    const result = await db
      .prepare(`SELECT id FROM ${table} WHERE archived_at IS NULL AND id IN (${chunk.map(() => "?").join(",")})`)
      .bind(...chunk)
      .all<{ id: unknown }>();
    for (const row of result.results ?? []) found.add(String(row.id));
  }
  return found;
}

/**
 * `flows.campaign_id` 已降级为**派生镜像**，仅为回滚读路径与旧工具保留（见 flow-visibility.ts）。
 * 每次关联集变化后重算：有剩余关联取最小的那个，没有则 NULL。
 * 不维护它会让 detach 后的 Campaign 继续通过镜像列吃到该 Flow（P0：DELETE 返回 ok 但点击仍在跑）。
 */
export async function refreshFlowCampaignMirror(db: D1Database, flowId: string): Promise<void> {
  if (!ID.test(flowId)) return;
  await db
    .prepare(
      `UPDATE flows SET campaign_id = (
         SELECT campaign_id FROM campaign_flows WHERE flow_id = ? ORDER BY campaign_id LIMIT 1
       ) WHERE id = ?`,
    )
    .bind(flowId, flowId)
    .run();
}

/** Attach one Flow to many Campaigns with Regular defaults; existing links are kept unchanged. */
export async function attachFlows(
  db: D1Database,
  flowId: string,
  campaignIds: Iterable<string>,
): Promise<{ attached: number; skipped: number }> {
  if (!ID.test(flowId)) return { attached: 0, skipped: [...ids(campaignIds)].length };
  const requested = ids(campaignIds);
  if (requested.length === 0) return { attached: 0, skipped: 0 };
  if (!(await activeIds(db, "flows", [flowId])).has(flowId)) return { attached: 0, skipped: requested.length };
  const campaigns = await activeIds(db, "campaigns", requested);
  let attached = 0;
  for (const campaignId of requested) {
    if (!campaigns.has(campaignId)) continue;
    const result = await db
      .prepare(
        `INSERT INTO campaign_flows (campaign_id, flow_id) VALUES (?, ?)
         ON CONFLICT(campaign_id, flow_id) DO NOTHING`,
      )
      .bind(campaignId, flowId)
      .run();
    attached += Number(result.meta?.changes ?? 0);
  }
  // A brand-new shared Flow keeps a mirror while it has associations, so rollback reads and the
  // runtime-preparation scope can still find it without going through campaign_flows.
  if (attached > 0) await refreshFlowCampaignMirror(db, flowId);
  return { attached, skipped: requested.length - attached };
}

export async function detachFlow(db: D1Database, flowId: string, campaignId: string): Promise<boolean> {
  if (!ID.test(flowId) || !ID.test(campaignId)) return false;
  const result = await db
    .prepare("DELETE FROM campaign_flows WHERE campaign_id = ? AND flow_id = ?")
    .bind(campaignId, flowId)
    .run();
  const removed = Number(result.meta?.changes ?? 0) > 0;
  // Recompute the mirror immediately: without this the detached Campaign still resolves the Flow
  // through `flows.campaign_id`, so clicks keep running a Flow the API just reported as detached.
  if (removed) await refreshFlowCampaignMirror(db, flowId);
  return removed;
}

export async function updateCampaignFlow(
  db: D1Database,
  flowId: string,
  campaignId: string,
  patch: CampaignFlowPatch,
): Promise<CampaignFlowWriteResult> {
  if (!ID.test(flowId) || !ID.test(campaignId)) return { ok: false, reason: "not_found" };
  const assignments: string[] = [];
  const bindings: unknown[] = [];
  for (const field of PATCH_FIELDS) {
    const value = patch[field];
    if (value === undefined) continue;
    assignments.push(`${field} = ?`);
    bindings.push(value);
  }
  if (assignments.length === 0) return { ok: true };
  assignments.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  try {
    const result = await db
      .prepare(`UPDATE campaign_flows SET ${assignments.join(", ")} WHERE campaign_id = ? AND flow_id = ?`)
      .bind(...bindings, campaignId, flowId)
      .run();
    return Number(result.meta?.changes ?? 0) > 0 ? { ok: true } : { ok: false, reason: "not_found" };
  } catch (error) {
    if (String((error as { message?: unknown }).message ?? "").includes("UNIQUE constraint failed")) {
      const field = patch.is_default === 1 ? "default" : "forced";
      return { ok: false, reason: "conflict", field };
    }
    throw error;
  }
}
