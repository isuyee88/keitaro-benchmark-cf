import type { Env } from "../types";
import { syncCampaignFlows } from "./flow-config";
import { isAllowedOutboundPostbackUrlTemplate } from "./outbound-url";

type RuntimeEnv = Pick<Env, "DB"> & Partial<Pick<Env, "DOMAIN_CONFIG_CACHE">>;
export interface MonitoringFlowAction {
  flowId: string | number;
  expectedRuntimeRevision: string;
  action: { type: "disable_flow" | "replace_direct_url"; value?: string };
  taskId?: number;
  expectedTaskRevision?: string;
  leaseToken?: string;
}
export interface FlowActionResult {
  state: "applied" | "conflict" | "unavailable";
  reason?: string;
  publicationState?: "published" | "pending";
}
interface Receipt {
  id: string;
  flow_id: number;
  campaign_id: string | null;
  expected_runtime_revision: string;
  action_type: string;
  action_value: string | null;
  task_id: number | null;
  task_revision: string | null;
  publication_state: "pending" | "published";
}
const receipt = (db: D1Database, id: string) =>
  db.prepare("SELECT * FROM flow_runtime_mutations WHERE id = ?").bind(id).first<Receipt>();
const validId = (id: unknown) => /^(?:[1-9]\d{0,14})$/.test(String(id));
const validRevision = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128;

function sameAction(row: Receipt, input: MonitoringFlowAction): boolean {
  return String(row.flow_id) === String(input.flowId) &&
    row.expected_runtime_revision === input.expectedRuntimeRevision && row.action_type === input.action.type &&
    row.action_value === (input.action.value ?? null) && row.task_id === (input.taskId ?? null) &&
    row.task_revision === (input.expectedTaskRevision ?? null);
}

/** Compare membership and edit generations around the KV write to retain newer edits as pending work. */
async function campaignGeneration(db: D1Database, campaignId: string): Promise<string> {
  const rows = await db.prepare("SELECT id, runtime_revision FROM flows WHERE campaign_id = ? AND archived_at IS NULL ORDER BY id")
    .bind(campaignId).all<{ id: number; runtime_revision: string }>();
  return JSON.stringify(rows.results);
}

async function publishCampaign(env: RuntimeEnv, campaignId: string, ownerId: string): Promise<boolean> {
  if (!env.DOMAIN_CONFIG_CACHE) return false;
  const token = crypto.randomUUID();
  const now = new Date().toISOString();
  const until = new Date(Date.now() + 60_000).toISOString();
  const lease = await env.DB.prepare(`UPDATE flow_runtime_mutations SET publish_token = ?, publish_until = ?
    WHERE id = ? AND publication_state = 'pending' AND (publish_until IS NULL OR publish_until <= ?)
      AND NOT EXISTS (SELECT 1 FROM flow_runtime_mutations AS busy
        WHERE busy.campaign_id = ? AND busy.publish_until > ?)
    RETURNING id`).bind(token, until, ownerId, now, campaignId, now).first();
  if (!lease) return false;
  try {
    // Capture IDs before the snapshot read; later mutations keep their own pending receipts.
    const pending = await env.DB.prepare("SELECT id FROM flow_runtime_mutations WHERE campaign_id = ? AND publication_state = 'pending' ORDER BY created_at,id LIMIT 90")
      .bind(campaignId).all<{ id: string }>();
    const before = await campaignGeneration(env.DB, campaignId);
    await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, campaignId);
    if (before !== await campaignGeneration(env.DB, campaignId)) return false;
    const ids = pending.results.map((row) => row.id);
    if (!ids.length) return false;
    const finishedAt = new Date().toISOString();
    const marked = await env.DB.prepare(`UPDATE flow_runtime_mutations SET publication_state = 'published', published_at = ?
      WHERE id IN (${ids.map(() => "?").join(",")}) AND publication_state = 'pending'
        AND EXISTS (SELECT 1 FROM flow_runtime_mutations AS owner WHERE owner.id = ? AND owner.publish_token = ? AND owner.publish_until > ?)`)
      .bind(finishedAt, ...ids, ownerId, token, finishedAt).run();
    return Number(marked.meta.changes) > 0;
  } catch {
    return false;
  } finally {
    // Never let bookkeeping failure hide a D1 action that has already committed.
    try {
      await env.DB.prepare("UPDATE flow_runtime_mutations SET publish_token = NULL, publish_until = NULL WHERE id = ? AND publish_token = ?")
        .bind(ownerId, token).run();
    } catch { /* Expiry permits a later Cron attempt. */ }
  }
}

async function applied(env: RuntimeEnv, row: Receipt): Promise<FlowActionResult> {
  if (row.publication_state === "published") return { state: "applied", publicationState: "published" };
  try {
    if (!row.campaign_id || await publishCampaign(env, row.campaign_id, row.id)) {
      if (!row.campaign_id)
        await env.DB.prepare("UPDATE flow_runtime_mutations SET publication_state = 'published', published_at = ? WHERE id = ?")
          .bind(new Date().toISOString(), row.id).run();
      return { state: "applied", publicationState: "published" };
    }
  } catch { /* Keep the receipt for a later publication attempt. */ }
  return { state: "applied", publicationState: "pending", reason: "cache-publication-pending" };
}

/** Narrow mutation boundary: no full-object replacement and no external action retry after an unknown write. */
export async function applyMonitoringFlowAction(env: RuntimeEnv, input: MonitoringFlowAction): Promise<FlowActionResult> {
  const taskGuard = input.taskId !== undefined || input.expectedTaskRevision !== undefined || input.leaseToken !== undefined;
  if (!validId(input.flowId) || !validRevision(input.expectedRuntimeRevision) ||
    (taskGuard && (!validId(input.taskId) || !validRevision(input.expectedTaskRevision) || !validRevision(input.leaseToken))))
    return { state: "unavailable", reason: "invalid-mutation-guard" };
  if (!input.action || !["disable_flow", "replace_direct_url"].includes(input.action.type))
    return { state: "unavailable", reason: "invalid-action" };
  if (input.action.type === "replace_direct_url" &&
    (typeof input.action.value !== "string" || !input.action.value.startsWith("https://") ||
      /[{}]/.test(input.action.value) || !isAllowedOutboundPostbackUrlTemplate(input.action.value)))
    return { state: "unavailable", reason: "invalid-replacement-url" };
  const operationId = taskGuard ? `monitoring:${input.taskId}:${input.leaseToken}` : crypto.randomUUID();
  try {
    const existing = await receipt(env.DB, operationId);
    if (existing) return sameAction(existing, input) ? applied(env, existing) : { state: "conflict", reason: "lease-action-mismatch" };
  } catch { return { state: "unavailable", reason: "mutation-store-unavailable" }; }

  const runtimeRevision = crypto.randomUUID();
  const direct = input.action.type === "replace_direct_url";
  const sets = direct ? "direct_url = ?, schema_revision = ?, runtime_revision = ?" : "state = 'inactive', runtime_revision = ?";
  const setParams = direct ? [input.action.value!, crypto.randomUUID(), runtimeRevision] : [runtimeRevision];
  const now = new Date().toISOString();
  const taskSql = taskGuard ? ` AND EXISTS (SELECT 1 FROM monitoring_tasks AS task WHERE task.id = ? AND task.flow_id = flows.id
    AND task.task_revision = ? AND task.lease_token = ? AND task.lease_until > ? AND task.state = 'active')` : "";
  const taskParams = taskGuard ? [input.taskId!, input.expectedTaskRevision!, input.leaseToken!, now] : [];
  const directGuard = direct ? ` AND direct_url IS NOT NULL AND direct_url <> '' AND action_type IS NULL
    AND landing_offer_mode = 'paired' AND offer_id IS NULL AND landing_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM flow_schema_rows WHERE flow_id = flows.id)
    AND NOT EXISTS (SELECT 1 FROM flow_landing_pool WHERE flow_id = flows.id)
    AND NOT EXISTS (SELECT 1 FROM flow_offer_pool WHERE flow_id = flows.id)` : "";
  try {
    await env.DB.batch([
      env.DB.prepare(`UPDATE flows SET ${sets}, updated_at = ? WHERE id = ? AND runtime_revision = ?
        AND archived_at IS NULL AND monitoring = 1 AND NOT EXISTS (SELECT 1 FROM flow_runtime_mutations WHERE id = ?)${taskSql}${directGuard}`)
        .bind(...setParams, now, input.flowId, input.expectedRuntimeRevision, operationId, ...taskParams),
      env.DB.prepare(`INSERT INTO flow_runtime_mutations
        (id,flow_id,campaign_id,expected_runtime_revision,runtime_revision,action_type,action_value,task_id,task_revision)
        SELECT ?,id,campaign_id,?,runtime_revision,?,?,?,? FROM flows WHERE id = ? AND runtime_revision = ?
          AND NOT EXISTS (SELECT 1 FROM flow_runtime_mutations WHERE id = ?)`)
        .bind(operationId, input.expectedRuntimeRevision, input.action.type, input.action.value ?? null,
          input.taskId ?? null, input.expectedTaskRevision ?? null, input.flowId, runtimeRevision, operationId),
    ]);
  } catch {
    // The transaction can have committed before a transport failure. Inspect once, never reissue it.
    try {
      const committed = await receipt(env.DB, operationId);
      if (committed && sameAction(committed, input)) return applied(env, committed);
    } catch { /* Outcome remains unknown. */ }
    return { state: "unavailable", reason: "mutation-result-unknown" };
  }
  try {
    const committed = await receipt(env.DB, operationId);
    return committed && sameAction(committed, input) ? applied(env, committed) : { state: "conflict", reason: "revision-or-lease-changed" };
  } catch { return { state: "unavailable", reason: "mutation-result-unknown" }; }
}

/** The existing minute Cron retries pending cache snapshots without replaying the business mutation. */
export async function drainFlowRuntimePublications(env: RuntimeEnv, options: { limit?: number } = {}) {
  const limit = Math.min(20, Math.max(0, Math.trunc(options.limit ?? 10)));
  if (!env.DOMAIN_CONFIG_CACHE || !Number.isFinite(limit) || limit === 0) return { attempted: 0, published: 0 };
  const rows = await env.DB.prepare(`SELECT * FROM flow_runtime_mutations WHERE publication_state = 'pending'
    ORDER BY created_at, id LIMIT ?`).bind(limit).all<Receipt>();
  let published = 0;
  for (const row of rows.results) {
    if ((await applied(env, row)).publicationState === "published") published += 1;
  }
  return { attempted: rows.results.length, published };
}
