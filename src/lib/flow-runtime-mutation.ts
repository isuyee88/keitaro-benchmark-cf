import type { Env } from "../types";
import { executeBatch, executeSql, prepareStmt, queryAll, queryOne } from "../infra/db";
import { drainCampaignFlowPublications, syncCampaignFlows } from "./flow-config";
import { isAllowedOutboundPostbackUrlTemplate } from "./outbound-url";
import { validFlowDirectUrl } from "../../shared/flow-schema";
import { flowCampaignLinkSql } from "./flow-visibility";

type RuntimeEnv = Pick<Env, "DB"> & Partial<Pick<Env, "DOMAIN_CONFIG_CACHE" | "TRACKER_ORIGIN">>;
export interface MonitoringFlowAction {
  flowId: string | number;
  expectedRuntimeRevision: string;
  action: { type: "disable_flow" | "replace_direct_url"; value?: string };
  taskId?: number;
  expectedTaskRevision?: string;
  leaseToken?: string;
  requestUrl?: string;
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
  publication_generation: number;
}
const receipt = (db: D1Database, id: string) =>
  queryOne<Receipt>(db, "SELECT * FROM flow_runtime_mutations WHERE id = ?", [id]);
const validId = (id: unknown) => /^(?:[1-9]\d{0,14})$/.test(String(id));
const validRevision = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 128;

function sameAction(row: Receipt, input: MonitoringFlowAction): boolean {
  return (
    String(row.flow_id) === String(input.flowId) &&
    row.expected_runtime_revision === input.expectedRuntimeRevision &&
    row.action_type === input.action.type &&
    row.action_value === (input.action.value ?? null) &&
    row.task_id === (input.taskId ?? null) &&
    row.task_revision === (input.expectedTaskRevision ?? null)
  );
}

/** Compare membership and edit generations around the KV write to retain newer edits as pending work. */
async function campaignGeneration(db: D1Database, campaignId: string): Promise<string> {
  // Membership is the shared association rule, matching the Flow set the snapshot that `syncCampaignFlows`
  // just wrote contains. The `flows.campaign_id` mirror names one arbitrary association, so this probe
  // compared a different set than the write it guards. A Flow edit landing mid-write is caught either
  // way — `flow_shared_publication_revision` bumps the publication generation — so this alignment is
  // about not comparing against a set the invariant does not describe, not about closing a live defect.
  const rows = await queryAll<{ id: number; runtime_revision: string }>(
    db,
    `SELECT f.id AS id, f.runtime_revision AS runtime_revision FROM flows f
       JOIN (${flowCampaignLinkSql()}) link ON link.flow_id=CAST(f.id AS TEXT)
       WHERE link.campaign_id=? AND f.archived_at IS NULL ORDER BY f.id`,
    [campaignId],
  );
  return JSON.stringify(rows);
}

async function publishCampaign(env: RuntimeEnv, campaignId: string, ownerId: string): Promise<boolean> {
  if (!env.DOMAIN_CONFIG_CACHE) return false;
  const token = crypto.randomUUID();
  const now = new Date().toISOString();
  const until = new Date(Date.now() + 60_000).toISOString();
  const lease = await queryOne(
    env.DB,
    `UPDATE flow_runtime_mutations SET publish_token = ?, publish_until = ?
    WHERE id = ? AND publication_state = 'pending' AND (publish_until IS NULL OR publish_until <= ?)
      AND NOT EXISTS (SELECT 1 FROM flow_runtime_mutations AS busy
        WHERE busy.campaign_id = ? AND busy.publish_until > ?)
    RETURNING id`,
    [token, until, ownerId, now, campaignId, now],
  );
  if (!lease) return false;
  const requeue = async () => {
    // A late writer may have overwritten a newer publisher after its own lease expired.
    // Incrementing the generation prevents that newer publisher's delayed ACK from clearing this repair.
    await executeSql(
      env.DB,
      `UPDATE flow_runtime_mutations SET publication_state = 'pending',
      publication_generation = publication_generation + 1, published_at = NULL WHERE id = ?`,
      [ownerId],
    );
  };
  try {
    // Capture IDs before the snapshot read; later mutations keep their own pending receipts.
    const captured = await queryAll<{ id: string; publication_generation: number }>(
      env.DB,
      "SELECT id,publication_generation FROM flow_runtime_mutations WHERE campaign_id = ? AND publication_state = 'pending' ORDER BY created_at,id LIMIT 40",
      [campaignId],
    );
    const before = await campaignGeneration(env.DB, campaignId);
    if (!(await syncCampaignFlows(env.DOMAIN_CONFIG_CACHE, env.DB, campaignId))) {
      await requeue();
      return false;
    }
    if (before !== (await campaignGeneration(env.DB, campaignId))) {
      await requeue();
      return false;
    }
    if (!captured.length) {
      await requeue();
      return false;
    }
    const finishedAt = new Date().toISOString();
    const marked = await executeSql(
      env.DB,
      `UPDATE flow_runtime_mutations SET publication_state = 'published', published_at = ?
      WHERE (${captured.map(() => "(id = ? AND publication_generation = ?)").join(" OR ")}) AND publication_state = 'pending'
        AND EXISTS (SELECT 1 FROM flow_runtime_mutations AS owner WHERE owner.id = ? AND owner.publish_token = ? AND owner.publish_until > ?)`,
      [finishedAt, ...captured.flatMap((row) => [row.id, row.publication_generation]), ownerId, token, finishedAt],
    );
    if (marked.changes > 0 && (await receipt(env.DB, ownerId))?.publication_state === "published") return true;
    await requeue();
    return false;
  } catch {
    try {
      await requeue();
    } catch {
      /* The durable receipt still records the applied action. */
    }
    return false;
  } finally {
    // Never let bookkeeping failure hide a D1 action that has already committed.
    try {
      await executeSql(
        env.DB,
        "UPDATE flow_runtime_mutations SET publish_token = NULL, publish_until = NULL WHERE id = ? AND publish_token = ?",
        [ownerId, token],
      );
    } catch {
      /* Expiry permits a later Cron attempt. */
    }
  }
}

async function applied(env: RuntimeEnv, row: Receipt): Promise<FlowActionResult> {
  if (row.publication_state === "published") return { state: "applied", publicationState: "published" };
  try {
    if (!row.campaign_id || (await publishCampaign(env, row.campaign_id, row.id))) {
      if (!row.campaign_id)
        await executeSql(
          env.DB,
          "UPDATE flow_runtime_mutations SET publication_state = 'published', published_at = ? WHERE id = ?",
          [new Date().toISOString(), row.id],
        );
      return { state: "applied", publicationState: "published" };
    }
  } catch {
    /* Keep the receipt for a later publication attempt. */
  }
  return { state: "applied", publicationState: "pending", reason: "cache-publication-pending" };
}

/** 变更守卫校验：flowId/runtimeRevision 必须合法；task 守卫出现则三个任务字段都要合法。 */
function monitoringMutationInputsValid(input: MonitoringFlowAction): boolean {
  const taskGuard =
    input.taskId !== undefined || input.expectedTaskRevision !== undefined || input.leaseToken !== undefined;
  if (!validId(input.flowId) || !validRevision(input.expectedRuntimeRevision)) return false;
  return (
    !taskGuard ||
    (validId(input.taskId) && validRevision(input.expectedTaskRevision) && validRevision(input.leaseToken))
  );
}

/** replace_direct_url 替换值非法：非 string / 双 URL 守卫 / 花括号 / 非 outbound 模板。 */
function monitoringReplacementUrlInvalid(input: MonitoringFlowAction, trackerOrigin: string | undefined): boolean {
  return (
    input.action!.type === "replace_direct_url" &&
    (typeof input.action!.value !== "string" ||
      !validFlowDirectUrl(input.action!.value, input.requestUrl) ||
      !validFlowDirectUrl(input.action!.value, trackerOrigin) ||
      /[{}]/.test(input.action!.value) ||
      !isAllowedOutboundPostbackUrlTemplate(input.action!.value))
  );
}

/** 收条结果：存在且同动作 → applied；否则返回给定 fallback（不重发任何外部动作）。 */
async function receiptOutcome(
  env: RuntimeEnv,
  operationId: string,
  input: MonitoringFlowAction,
  fallback: FlowActionResult,
): Promise<FlowActionResult> {
  try {
    const committed = await receipt(env.DB, operationId);
    return committed && sameAction(committed, input) ? applied(env, committed) : fallback;
  } catch {
    return fallback;
  }
}

/** 构造 UPDATE flows + INSERT flow_runtime_mutations 两条语句（同一 atomoid operationId 去重）。 */
function monitoringMutationStatements(
  db: D1Database,
  input: MonitoringFlowAction,
  operationId: string,
  runtimeRevision: string,
): D1PreparedStatement[] {
  const taskGuard =
    input.taskId !== undefined || input.expectedTaskRevision !== undefined || input.leaseToken !== undefined;
  const direct = input.action!.type === "replace_direct_url";
  const sets = direct
    ? "direct_url = ?, schema_revision = ?, runtime_revision = ?"
    : "state = 'inactive', runtime_revision = ?";
  const setParams = direct ? [input.action!.value!, crypto.randomUUID(), runtimeRevision] : [runtimeRevision];
  const now = new Date().toISOString();
  const taskSql = taskGuard
    ? ` AND EXISTS (SELECT 1 FROM monitoring_tasks AS task WHERE task.id = ? AND task.flow_id = flows.id
    AND task.task_revision = ? AND task.lease_token = ? AND task.lease_until > ? AND task.state = 'active')`
    : "";
  const taskParams = taskGuard ? [input.taskId!, input.expectedTaskRevision!, input.leaseToken!, now] : [];
  const directGuard = direct
    ? ` AND direct_url IS NOT NULL AND direct_url <> '' AND action_type IS NULL
    AND landing_offer_mode = 'paired' AND offer_id IS NULL AND landing_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM flow_schema_rows WHERE flow_id = flows.id)
    AND NOT EXISTS (SELECT 1 FROM flow_landing_pool WHERE flow_id = flows.id)
    AND NOT EXISTS (SELECT 1 FROM flow_offer_pool WHERE flow_id = flows.id)
    AND NOT EXISTS (SELECT 1 FROM domains WHERE lower(rtrim(hostname, '.')) = ?)`
    : "";
  const directParams = direct ? [new URL(input.action!.value!).hostname.toLowerCase().replace(/\.+$/, "")] : [];
  return [
    prepareStmt(
      db,
      `UPDATE flows SET ${sets}, updated_at = ? WHERE id = ? AND runtime_revision = ?
      AND archived_at IS NULL AND monitoring = 1 AND NOT EXISTS (SELECT 1 FROM flow_runtime_mutations WHERE id = ?)${taskSql}${directGuard}`,
      [...setParams, now, input.flowId, input.expectedRuntimeRevision, operationId, ...taskParams, ...directParams],
    ),
    prepareStmt(
      db,
      `INSERT INTO flow_runtime_mutations
      (id,flow_id,campaign_id,expected_runtime_revision,runtime_revision,action_type,action_value,task_id,task_revision)
      SELECT ?,id,campaign_id,?,runtime_revision,?,?,?,? FROM flows WHERE id = ? AND runtime_revision = ?
        AND NOT EXISTS (SELECT 1 FROM flow_runtime_mutations WHERE id = ?)`,
      [
        operationId,
        input.expectedRuntimeRevision,
        input.action!.type,
        input.action!.value ?? null,
        input.taskId ?? null,
        input.expectedTaskRevision ?? null,
        input.flowId,
        runtimeRevision,
        operationId,
      ],
    ),
  ];
}

/** Narrow mutation boundary: no full-object replacement and no external action retry after an unknown write. */
export async function applyMonitoringFlowAction(
  env: RuntimeEnv,
  input: MonitoringFlowAction,
): Promise<FlowActionResult> {
  const taskGuard =
    input.taskId !== undefined || input.expectedTaskRevision !== undefined || input.leaseToken !== undefined;
  if (!monitoringMutationInputsValid(input)) return { state: "unavailable", reason: "invalid-mutation-guard" };
  if (!input.action || !["disable_flow", "replace_direct_url"].includes(input.action.type))
    return { state: "unavailable", reason: "invalid-action" };
  if (monitoringReplacementUrlInvalid(input, env.TRACKER_ORIGIN))
    return { state: "unavailable", reason: "invalid-replacement-url" };
  const operationId = taskGuard ? `monitoring:${input.taskId}:${input.leaseToken}` : crypto.randomUUID();
  try {
    const existing = await receipt(env.DB, operationId);
    if (existing)
      return sameAction(existing, input)
        ? applied(env, existing)
        : { state: "conflict", reason: "lease-action-mismatch" };
  } catch {
    return { state: "unavailable", reason: "mutation-store-unavailable" };
  }

  const runtimeRevision = crypto.randomUUID();
  try {
    await executeBatch(env.DB, monitoringMutationStatements(env.DB, input, operationId, runtimeRevision));
  } catch {
    // The transaction can have committed before a transport failure. Inspect once, never reissue it.
    return receiptOutcome(env, operationId, input, {
      state: "unavailable",
      reason: "mutation-result-unknown",
    });
  }
  return receiptOutcome(env, operationId, input, { state: "conflict", reason: "revision-or-lease-changed" });
}

/** The existing minute Cron retries pending cache snapshots without replaying the business mutation. */
export async function drainFlowRuntimePublications(env: RuntimeEnv, options: { limit?: number } = {}) {
  const limit = Math.min(20, Math.max(0, Math.trunc(options.limit ?? 10)));
  if (!env.DOMAIN_CONFIG_CACHE || !Number.isFinite(limit) || limit === 0) return { attempted: 0, published: 0 };
  const rows = await queryAll<Receipt>(
    env.DB,
    `SELECT * FROM flow_runtime_mutations WHERE publication_state = 'pending'
    ORDER BY created_at, id LIMIT ?`,
    [limit],
  );
  let published = 0;
  for (const row of rows) {
    if ((await applied(env, row)).publicationState === "published") published += 1;
  }
  const campaigns = await drainCampaignFlowPublications(env.DOMAIN_CONFIG_CACHE, env.DB, { limit });
  return { attempted: rows.length + campaigns.attempted, published: published + campaigns.published };
}
