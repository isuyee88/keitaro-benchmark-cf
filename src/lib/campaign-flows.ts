import type { D1Database } from "@cloudflare/workers-types";
import type { EntityQuery } from "./entities";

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

/**
 * Campaigns that currently hold a live reference to the Flow. Archived Campaigns are excluded:
 * they serve no traffic and cannot be detached from (the attach API only writes to live Campaigns),
 * so counting them would block the Flow's archive permanently with a `referencedBy` list naming a
 * Campaign the operator can no longer act on. `countFlowCampaigns` is the raw row count instead.
 */
export async function listFlowCampaigns(db: D1Database, flowId: string): Promise<string[]> {
  if (!ID.test(flowId)) return [];
  const result = await db
    .prepare(
      `SELECT cf.campaign_id FROM campaign_flows cf
        JOIN campaigns c ON CAST(c.id AS TEXT) = cf.campaign_id AND c.archived_at IS NULL
        WHERE cf.flow_id = ? ORDER BY cf.campaign_id ASC`,
    )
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

/** Seed values for a new association: the Flow's own routing fields, exactly as migration 0063 backfills. */
interface FlowRoutingSeed {
  schema_revision: string;
  runtime_revision: string;
  weight: number;
  position: number;
  is_default: number;
  state: string;
  collect_clicks: number;
}
async function flowRoutingSeed(db: D1Database, flowId: string): Promise<FlowRoutingSeed | null> {
  const row = await db
    .prepare(
      "SELECT weight, position, is_default, state, collect_clicks, schema_revision, runtime_revision FROM flows WHERE id = ? AND archived_at IS NULL",
    )
    .bind(flowId)
    .first<FlowRoutingSeed>();
  return row ? row : null;
}

/** The Default/Forced kind occupying each Campaign, ignoring one Flow's own association. */
async function occupiedKinds(
  db: D1Database,
  campaignIds: string[],
  ignoreFlowId?: string,
): Promise<Map<string, Set<number>>> {
  const out = new Map<string, Set<number>>();
  for (const chunk of chunks(campaignIds)) {
    const result = await db
      .prepare(
        `SELECT campaign_id, is_default FROM campaign_flows
         WHERE is_default IN (1, 2) AND flow_id <> ? AND campaign_id IN (${chunk.map(() => "?").join(",")})`,
      )
      .bind(ignoreFlowId ?? "", ...chunk)
      .all<{ campaign_id: unknown; is_default: unknown }>();
    for (const row of result.results ?? []) {
      const key = String(row.campaign_id);
      const set = out.get(key) ?? new Set<number>();
      set.add(Number(row.is_default));
      out.set(key, set);
    }
  }
  return out;
}

/**
 * `flows.campaign_id` 已降级为**派生镜像**，仅为回滚读路径与旧工具保留（见 flow-visibility.ts）。
 * 每次关联集变化后重算：有剩余关联取最小的那个，没有则 NULL。
 * 不维护它会让 detach 后的 Campaign 继续通过镜像列吃到该 Flow（P0：DELETE 返回 ok 但点击仍在跑）。
 *
 * Campaign id 后端是 INTEGER 但按 TEXT 存储，裸 `ORDER BY campaign_id` 走字典序，会把 `'10'`
 * 判为小于 `'2'`。镜像只服务回滚读与「全局无关联」兜底，两种排序都能工作，但必须确定且符合
 * 文档的「最小 id」口径，不能取决于位数。
 *
 * 这条 UPDATE 有两个调用点（此处与 `detachFlow` 的同批语句），共用下面这一份文本，避免两处
 * 各自拼写后悄悄漂移。
 */
const MIRROR_UPDATE_SQL = `UPDATE flows SET campaign_id = (
   SELECT campaign_id FROM campaign_flows WHERE flow_id = ?
   ORDER BY CAST(campaign_id AS INTEGER), campaign_id LIMIT 1
 ) WHERE id = ?`;

export async function refreshFlowCampaignMirror(db: D1Database, flowId: string): Promise<void> {
  if (!ID.test(flowId)) return;
  await db.prepare(MIRROR_UPDATE_SQL).bind(flowId, flowId).run();
}

/**
 * Attach one Flow to many Campaigns. New associations are seeded with the Flow's own routing
 * fields exactly as migration 0063 backfills them — seeding the column defaults instead would
 * turn a Default Flow into a Regular one and change which Flow the hot path picks.
 * Existing links are kept unchanged. A Campaign that already holds another Default/Forced keeps
 * it: the Flow still attaches, as Regular.
 */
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
  const seed = await flowRoutingSeed(db, flowId);
  if (!seed) return { attached: 0, skipped: requested.length };
  const occupied = await occupiedKinds(db, [...campaigns], flowId);
  const insert = async (campaignId: string, kind: number) => {
    const results = await db.batch([
      // Materialize a live legacy owner before the first new association takes authority.
      // Otherwise attaching to B would make A's mirror-only route disappear.
      db
        .prepare(
          `INSERT INTO campaign_flows (campaign_id, flow_id, weight, position, is_default, state, collect_clicks)
        SELECT f.campaign_id, f.id, f.weight, f.position,
          CASE WHEN EXISTS (SELECT 1 FROM campaign_flows held WHERE held.campaign_id=f.campaign_id AND held.is_default=f.is_default AND f.is_default<>0)
            THEN 0 ELSE f.is_default END, f.state, f.collect_clicks
        FROM flows f JOIN campaigns owner ON owner.id=f.campaign_id AND owner.archived_at IS NULL
        WHERE f.id=? AND f.archived_at IS NULL AND f.campaign_id<>?
          AND f.schema_revision=? AND f.runtime_revision=?
          AND NOT EXISTS (SELECT 1 FROM campaign_flows linked WHERE linked.flow_id=CAST(f.id AS TEXT))
        ON CONFLICT DO NOTHING`,
        )
        .bind(flowId, campaignId, seed.schema_revision, seed.runtime_revision),
      db
        .prepare(
          `INSERT INTO campaign_flows (campaign_id, flow_id, weight, position, is_default, state, collect_clicks)
         SELECT ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM flows WHERE id = ? AND archived_at IS NULL
           AND schema_revision=? AND runtime_revision=?
           AND (action_type IS NOT 'send_to_campaign' OR trim(action_payload) <> ?))
           AND EXISTS (SELECT 1 FROM campaigns WHERE id = ? AND archived_at IS NULL)
         ON CONFLICT(campaign_id, flow_id) DO NOTHING`,
        )
        .bind(
          campaignId,
          flowId,
          Number(seed.weight),
          Number(seed.position),
          kind,
          String(seed.state),
          Number(seed.collect_clicks),
          flowId,
          seed.schema_revision,
          seed.runtime_revision,
          campaignId,
          campaignId,
        ),
      db.prepare("SELECT changes() AS attached"),
    ]);
    return Number((results[2].results?.[0] as { attached?: number } | undefined)?.attached ?? 0);
  };
  let attached = 0;
  for (const campaignId of requested) {
    if (!campaigns.has(campaignId)) continue;
    const wanted = Number(seed.is_default);
    const kind = wanted !== 0 && (occupied.get(campaignId)?.has(wanted) ?? false) ? 0 : wanted;
    let result = await insert(campaignId, kind);
    // The slot may be taken between the read above and this write; keep the Flow attached rather
    // than surfacing a UNIQUE failure from a partial index the caller cannot see.
    if (result === 0 && kind !== 0) result = await insert(campaignId, 0);
    attached += result;
  }
  // A brand-new shared Flow keeps a mirror while it has associations, so rollback reads and the
  // runtime-preparation scope can still find it without going through campaign_flows.
  if (attached > 0) await refreshFlowCampaignMirror(db, flowId);
  return { attached, skipped: requested.length - attached };
}

/**
 * Write-through for fields the Flow row still edits. The B2a entity editor changes
 * `flows.weight / position / is_default / state / collect_clicks`, while the hot path prefers the
 * association's copy of those fields — without this, editing a legacy Flow would keep routing on
 * the values captured when the association was seeded.
 *
 * A shared Flow has one association per Campaign, so the edit reaches **every** Campaign that still
 * holds the value the Flow had before this edit (`previous`, read before the row was written).
 * Associations that were tuned through `PATCH /flows/:id/attach/:campaignId` hold a different value
 * and are left alone: they are per-Campaign overrides, and reverting them on an unrelated edit to
 * the Flow's `state` is exactly what this predicate exists to prevent. `is_default` additionally
 * never lands in a Default/Forced slot another Flow already owns in that Campaign.
 */
export async function mirrorFlowRoutingToAssociation(
  db: D1Database,
  flowId: string,
  previous: Partial<CampaignFlowPatch> | null | undefined,
  changed: ReadonlyArray<keyof CampaignFlowPatch>,
): Promise<void> {
  if (!ID.test(flowId) || !previous || changed.length === 0) return;
  const seed = await flowRoutingSeed(db, flowId);
  if (!seed) return;
  const query = flowRoutingAssociationQuery(flowId, previous, seed, changed);
  if (query)
    await db
      .prepare(query.sql)
      .bind(...query.params)
      .run();
}

/** The Flow writer puts this statement in the parent CAS transaction. */
export function flowRoutingAssociationQuery(
  flowId: string,
  previous: Partial<CampaignFlowPatch>,
  next: Record<string, unknown> | FlowRoutingSeed,
  changed: ReadonlyArray<keyof CampaignFlowPatch>,
): EntityQuery | null {
  if (!changed.length) return null;
  const assignments: string[] = [];
  // SET placeholders and WHERE placeholders are separate runs in the emitted SQL, so their bindings
  // must be collected separately — interleaving them only happens to line up for one changed field.
  const setBindings: unknown[] = [];
  const guard: string[] = [];
  const guardBindings: unknown[] = [];
  const value = (field: keyof CampaignFlowPatch, raw: unknown) =>
    field === "state" ? String(raw ?? "active") : Number(raw ?? 0);
  // Taking a Default/Forced slot is only safe where no other Flow already holds it in that
  // Campaign; demotions to Regular are unconditional. The exclusion must apply to the
  // is_default CASE only — folding it into the statement's WHERE as `campaign_id <> ?` excluded
  // the entire row and silently cancelled weight/position/state propagation for that Campaign.
  for (const field of changed) {
    const prior = value(field, previous[field]);
    const slot = field === "is_default" && Number(next.is_default) !== 0;
    const slotCondition = slot
      ? `NOT EXISTS (SELECT 1 FROM campaign_flows held WHERE held.campaign_id=cf.campaign_id AND held.flow_id<>cf.flow_id AND held.is_default=?) AND ${field}=?`
      : `${field} = ?`;
    assignments.push(`${field} = CASE WHEN ${slotCondition} THEN ? ELSE ${field} END`);
    if (slot) setBindings.push(Number(next.is_default));
    setBindings.push(prior, value(field, next[field]));
    guard.push(`${field} = ?`);
    guardBindings.push(prior);
  }
  assignments.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  return {
    sql: `UPDATE campaign_flows AS cf SET ${assignments.join(", ")} WHERE (${guard.join(" OR ")}) AND flow_id = ?
      AND EXISTS (SELECT 1 FROM flows WHERE id=cf.flow_id AND runtime_revision=? AND archived_at IS NULL)`,
    params: [...setBindings, ...guardBindings, flowId, next.runtime_revision],
  };
}

export async function detachFlow(
  db: D1Database,
  flowId: string,
  campaignId: string,
  guard: (query: EntityQuery) => EntityQuery = (query) => query,
): Promise<boolean> {
  if (!ID.test(flowId) || !ID.test(campaignId)) return false;
  // Update the compatibility mirror and delete the explicit pair in one atomic batch.
  // A mirror-only Flow is a member only when it has no explicit associations.
  const query = guard({
    sql: `UPDATE flows SET campaign_id = (
      SELECT campaign_id FROM campaign_flows WHERE flow_id = flows.id AND campaign_id <> ?
      ORDER BY CAST(campaign_id AS INTEGER), campaign_id LIMIT 1
    ) WHERE id = ? AND (
      EXISTS (SELECT 1 FROM campaign_flows WHERE flow_id = flows.id AND campaign_id = ?)
      OR (campaign_id = ? AND NOT EXISTS (SELECT 1 FROM campaign_flows WHERE flow_id = flows.id))
    )`,
    params: [campaignId, flowId, campaignId, campaignId],
  });
  const [updated, deleted] = await db.batch([
    db.prepare(query.sql).bind(...query.params),
    // changes() refers to the preceding guarded parent UPDATE, excluding trigger writes.
    db
      .prepare("DELETE FROM campaign_flows WHERE campaign_id = ? AND flow_id = ? AND changes() > 0")
      .bind(campaignId, flowId),
  ]);
  return Number(updated.meta?.changes ?? 0) > 0 || Number(deleted.meta?.changes ?? 0) > 0;
}

export async function updateCampaignFlow(
  db: D1Database,
  flowId: string,
  campaignId: string,
  patch: CampaignFlowPatch,
  guard: (query: EntityQuery) => EntityQuery = (query) => query,
): Promise<CampaignFlowWriteResult> {
  if (!ID.test(flowId) || !ID.test(campaignId)) return { ok: false, reason: "not_found" };
  const fields = PATCH_FIELDS.filter((field) => patch[field] !== undefined);
  if (!fields.length) return { ok: true };
  const values = PATCH_FIELDS.map((field) => patch[field] ?? null);
  const seed = PATCH_FIELDS.map((field) => `COALESCE(?, cf.${field}, f.${field})`).join(", ");
  const assignments = fields.map((field) => `${field} = excluded.${field}`).join(", ");
  const query = guard({
    sql: `INSERT INTO campaign_flows (campaign_id, flow_id, ${PATCH_FIELDS.join(", ")}, created_at, updated_at)
      SELECT c.id, f.id, ${seed}, f.created_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM flows f
      JOIN campaigns c ON c.id = ? AND c.archived_at IS NULL
      LEFT JOIN campaign_flows cf ON cf.campaign_id = ? AND cf.flow_id = f.id
      WHERE f.id = ? AND f.archived_at IS NULL AND (
        cf.flow_id IS NOT NULL OR (f.campaign_id = ? AND
          NOT EXISTS (SELECT 1 FROM campaign_flows linked WHERE linked.flow_id = f.id))
      )`,
    params: [...values, campaignId, campaignId, flowId, campaignId],
  });
  try {
    const result = await db
      .prepare(
        `${query.sql}
         ON CONFLICT(campaign_id, flow_id) DO UPDATE SET ${assignments}, updated_at = excluded.updated_at`,
      )
      .bind(...query.params)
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
