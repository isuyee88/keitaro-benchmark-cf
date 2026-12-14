import type { Env } from "../types";
import { executeBatch, executeSql, prepareStmt, queryAll, queryOne } from "../infra/db";
import { applyMonitoringFlowAction } from "./flow-runtime-mutation";
import {
  extractMonitoringUrl,
  monitoringRequest,
  MonitoringNetworkError,
  safeMonitoringUrl,
} from "./monitoring-network";

const LEASE_MS = 60_000;
const DUE_BATCH_LIMIT = 10;
const MAX_DUE_BATCH_LIMIT = 20;
const DUE_CONCURRENCY = 3;

export interface MonitoringTaskRow {
  id: number;
  flow_id: number;
  target_type: "url" | "offer";
  target_value: string;
  condition_type: "url_is_down" | "not_respond" | "contains" | "not_contains" | "always" | "av_detected";
  condition_value: string | null;
  action_type: "disable_flow" | "do_nothing" | "replace_direct_url" | "webhook" | "grab_from_page";
  action_value: string | null;
  interval_minutes: number;
  state: "active" | "paused";
  last_run_at: string | null;
  last_result: string | null;
  task_revision?: string;
  lease_token?: string | null;
  lease_until?: string | null;
  alternative_urls?: string;
  scan_page?: number;
}

export interface RunOutcome {
  outcome: "met" | "not_met" | "error" | "unavailable" | "skipped";
  cause: string;
  last_result: string;
  last_run_at: string;
  actionApplied: boolean;
  actionState: "applied" | "not_applied" | "conflict" | "unavailable" | "error";
  actionReason?: string;
  eventId?: string;
  recordingState?: "unavailable";
}

type Evaluation = Pick<RunOutcome, "outcome" | "cause">;
type ActionResult = Pick<RunOutcome, "actionApplied" | "actionState" | "actionReason">;
interface Lease {
  task: MonitoringTaskRow;
  token: string;
  eventId: string;
  flowRevision: string;
  startedAt: string;
  requestUrl?: string;
}
const noAction: ActionResult = { actionApplied: false, actionState: "not_applied" };

function receipt(evaluation: Evaluation, action = noAction, eventId?: string): RunOutcome {
  return {
    ...evaluation,
    ...action,
    last_result: `${evaluation.outcome}:${evaluation.cause}`,
    last_run_at: new Date().toISOString(),
    ...(eventId ? { eventId } : {}),
  };
}

async function claimTask(
  env: Env,
  input: MonitoringTaskRow,
  source: "manual" | "cron",
  dueAt: string,
  requestUrl?: string,
): Promise<Lease | RunOutcome> {
  const task = await queryOne<MonitoringTaskRow>(
    env.DB,
    "SELECT * FROM monitoring_tasks WHERE id = ? AND flow_id = ?",
    [input.id, input.flow_id],
  );
  if (!task || task.state !== "active") return receipt({ outcome: "skipped", cause: "task-unavailable" });
  const flow = await queryOne<{ runtime_revision: string }>(
    env.DB,
    "SELECT runtime_revision FROM flows WHERE id = ? AND archived_at IS NULL AND monitoring = 1",
    [task.flow_id],
  );
  if (!flow) return receipt({ outcome: "skipped", cause: "flow-unavailable" });
  const startedAt = new Date().toISOString();
  const token = crypto.randomUUID();
  const claimed = await queryOne<MonitoringTaskRow>(
    env.DB,
    `UPDATE monitoring_tasks SET lease_token = ?, lease_until = ?
     WHERE id = ? AND task_revision = ? AND state = 'active'
       AND (lease_until IS NULL OR lease_until <= ?)
       AND (? = 'manual' OR last_run_at IS NULL
         OR julianday(last_run_at) + interval_minutes / 1440.0 <= julianday(?))
       AND EXISTS (SELECT 1 FROM flows WHERE id = monitoring_tasks.flow_id
         AND archived_at IS NULL AND monitoring = 1)
     RETURNING *`,
    [token, new Date(Date.now() + LEASE_MS).toISOString(), task.id, task.task_revision, startedAt, source, dueAt],
  );
  if (!claimed) return receipt({ outcome: "skipped", cause: "lease-held" });
  const lease = {
    task: claimed,
    token,
    eventId: crypto.randomUUID(),
    flowRevision: flow.runtime_revision,
    startedAt,
    requestUrl,
  };
  await executeSql(
    env.DB,
    `INSERT INTO monitoring_events
     (id,task_id,flow_id,task_revision,flow_revision,source,started_at,condition_outcome,cause,action_type,action_state)
     VALUES (?,?,?,?,?,?,?,'running','running',?,'not_applied')`,
    [
      lease.eventId,
      task.id,
      task.flow_id,
      task.task_revision,
      flow.runtime_revision,
      source,
      startedAt,
      task.action_type,
    ],
  );
  return lease;
}

/** Both entry points use the same task and Flow revision checks after every external request. */
async function leaseIsCurrent(env: Env, lease: Lease): Promise<boolean> {
  const current = await queryOne(
    env.DB,
    `SELECT t.id FROM monitoring_tasks t JOIN flows f ON f.id = t.flow_id
     WHERE t.id = ? AND t.task_revision = ? AND t.lease_token = ? AND t.lease_until > ?
       AND t.state = 'active' AND f.runtime_revision = ? AND f.archived_at IS NULL AND f.monitoring = 1`,
    [lease.task.id, lease.task.task_revision, lease.token, new Date().toISOString(), lease.flowRevision],
  );
  return current !== null;
}

async function resolveTargetUrl(env: Env, task: MonitoringTaskRow): Promise<string | null> {
  if (task.target_type === "url") return task.target_value;
  if (task.target_type !== "offer" || !/^[1-9]\d*$/.test(task.target_value)) return null;
  const offer = await queryOne<{ url: string }>(env.DB, "SELECT url FROM offers WHERE id = ? AND archived_at IS NULL", [
    task.target_value,
  ]);
  return offer?.url ?? null;
}

function isDownCondition(task: MonitoringTaskRow): boolean {
  return task.condition_type === "not_respond" || task.condition_type === "url_is_down";
}

function downOutcome(response: { status: number }): Evaluation {
  return {
    outcome: response.status === 404 || response.status === 410 || response.status >= 500 ? "met" : "not_met",
    cause: `http-${response.status}`,
  };
}

function containsOutcome(response: { status: number; body: string }, task: MonitoringTaskRow): Evaluation {
  const hit = response.body.includes(task.condition_value!);
  return {
    outcome: (task.condition_type === "contains" ? hit : !hit) ? "met" : "not_met",
    cause: `http-${response.status}:${hit ? "contains" : "no-contains"}`,
  };
}

function evaluationErrorOutcome(error: unknown, down: boolean): Evaluation {
  const code = error instanceof MonitoringNetworkError ? error.code : "fetch-error";
  if (code === "fetch-error")
    return { outcome: down ? "met" : "error", cause: down ? code : "fetch-error:request-failed" };
  return { outcome: "unavailable", cause: code };
}

async function evaluate(env: Env, task: MonitoringTaskRow): Promise<Evaluation> {
  if (task.condition_type === "av_detected") return { outcome: "unavailable", cause: "av-provider-unavailable" };
  if (task.condition_type === "always") return { outcome: "met", cause: "always" };
  const down = isDownCondition(task);
  if (!down && task.condition_type !== "contains" && task.condition_type !== "not_contains")
    return { outcome: "unavailable", cause: "unsupported-condition" };
  if (!down && !task.condition_value) return { outcome: "unavailable", cause: "condition-value-required" };
  const url = await resolveTargetUrl(env, task);
  if (!url) return { outcome: "error", cause: "target-unresolved" };
  try {
    const response = await monitoringRequest(url, { readBody: !down });
    return down ? downOutcome(response) : containsOutcome(response, task);
  } catch (error) {
    return evaluationErrorOutcome(error, down);
  }
}

function replacementUrl(task: MonitoringTaskRow): string | null {
  const urls = [task.action_value, ...(task.alternative_urls ?? "").split(/\r?\n/)]
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => value.trim());
  if (urls.length === 0 || urls.length > 16 || urls.some((url) => !safeMonitoringUrl(url, true))) return null;
  return urls[0];
}

/** webhook 动作：目标非安全 URL / 非 2xx / 网络错误 → 相应 ActionResult。 */
async function executeWebhook(env: Env, lease: Lease): Promise<ActionResult> {
  const { task } = lease;
  if (!task.action_value || !safeMonitoringUrl(task.action_value))
    return { actionApplied: false, actionState: "unavailable", actionReason: "unsafe-webhook-url" };
  try {
    const response = await monitoringRequest(task.action_value, {
      method: "POST",
      eventId: lease.eventId,
      body: JSON.stringify({
        taskId: task.id,
        flowId: task.flow_id,
        eventId: lease.eventId,
        condition: task.condition_type,
      }),
    });
    return response.status >= 200 && response.status < 300
      ? { actionApplied: true, actionState: "applied" }
      : { actionApplied: false, actionState: "error", actionReason: `webhook-http-${response.status}` };
  } catch (error) {
    return {
      actionApplied: false,
      actionState: "error",
      actionReason: error instanceof MonitoringNetworkError ? error.code : "webhook-failed",
    };
  }
}

/** grab_from_page 动作：抓取旋转页首个合法 URL；抓取失败/无结果 → null。 */
async function grabRotatorValue(task: MonitoringTaskRow): Promise<string | null> {
  if (!task.action_value) return null;
  try {
    const response = await monitoringRequest(task.action_value, { readBody: true });
    if (response.status >= 200 && response.status < 300) return extractMonitoringUrl(response.body);
  } catch {
    /* Details from external pages never enter run receipts. */
  }
  return null;
}

async function executeAction(env: Env, lease: Lease): Promise<ActionResult> {
  const { task } = lease;
  if (!(await leaseIsCurrent(env, lease)))
    return { actionApplied: false, actionState: "conflict", actionReason: "configuration-changed" };
  if (task.action_type === "do_nothing")
    return { actionApplied: false, actionState: "not_applied", actionReason: "configured-do-nothing" };
  if (task.action_type === "webhook") return executeWebhook(env, lease);
  let value: string | null = null;
  let action: Parameters<typeof applyMonitoringFlowAction>[1]["action"] = { type: "replace_direct_url" };
  if (task.action_type === "grab_from_page") {
    value = await grabRotatorValue(task);
    if (!value) return { actionApplied: false, actionState: "unavailable", actionReason: "rotator-url-unavailable" };
  } else if (task.action_type === "replace_direct_url") {
    value = replacementUrl(task);
    if (!value)
      return { actionApplied: false, actionState: "unavailable", actionReason: "replacement-url-unavailable" };
  } else if (task.action_type === "disable_flow") {
    action = { type: "disable_flow" };
  } else {
    return { actionApplied: false, actionState: "unavailable", actionReason: "unsupported-action" };
  }
  const result = await applyMonitoringFlowAction(env, {
    flowId: String(task.flow_id),
    expectedRuntimeRevision: lease.flowRevision,
    taskId: task.id,
    expectedTaskRevision: task.task_revision!,
    leaseToken: lease.token,
    requestUrl: lease.requestUrl,
    action: value ? { ...action, value } : action,
  });
  return {
    actionApplied: result.state === "applied",
    actionState: result.state,
    ...(result.reason ? { actionReason: result.reason } : {}),
  };
}

async function finish(env: Env, lease: Lease, result: RunOutcome): Promise<RunOutcome> {
  await executeBatch(env.DB, [
    prepareStmt(
      env.DB,
      `UPDATE monitoring_tasks SET last_run_at = ?, last_result = ?, lease_token = NULL, lease_until = NULL
       WHERE id = ? AND task_revision = ? AND lease_token = ? AND lease_until > ?`,
      [
        result.last_run_at,
        result.last_result,
        lease.task.id,
        lease.task.task_revision,
        lease.token,
        result.last_run_at,
      ],
    ),
    prepareStmt(
      env.DB,
      `UPDATE monitoring_events SET completed_at = ?, condition_outcome = ?, cause = ?,
       action_state = ?, action_applied = ?, action_reason = ? WHERE id = ?`,
      [
        result.last_run_at,
        result.outcome,
        result.cause,
        result.actionState,
        result.actionApplied ? 1 : 0,
        result.actionReason ?? null,
        lease.eventId,
      ],
    ),
  ]);
  return result;
}

/** Manual and Cron share one leased runner. No raw network errors, HTML, or secrets are persisted. */
export async function runMonitoringTask(
  env: Env,
  input: MonitoringTaskRow,
  options: { source?: "manual" | "cron"; now?: number; requestUrl?: string } = {},
): Promise<RunOutcome> {
  let lease: Lease | undefined;
  let completed: RunOutcome | undefined;
  try {
    const claimed = await claimTask(
      env,
      input,
      options.source ?? "manual",
      new Date(options.now ?? Date.now()).toISOString(),
      options.requestUrl,
    );
    if (!("task" in claimed)) return claimed;
    lease = claimed;
    const evaluation = await evaluate(env, lease.task);
    const action = !(await leaseIsCurrent(env, lease))
      ? { actionApplied: false, actionState: "conflict" as const, actionReason: "configuration-changed" }
      : evaluation.outcome === "met"
        ? await executeAction(env, lease)
        : noAction;
    completed = receipt(evaluation, action, lease.eventId);
    return await finish(env, lease, completed);
  } catch {
    if (completed) {
      try {
        return await finish(env, lease!, completed);
      } catch {
        return { ...completed, recordingState: "unavailable" };
      }
    }
    const result = receipt(
      { outcome: "error", cause: "execution-unavailable" },
      { actionApplied: false, actionState: "error" },
      lease?.eventId,
    );
    if (lease) {
      try {
        return await finish(env, lease, result);
      } catch {
        /* An expired lease allows a later bounded retry. */
      }
    }
    return result;
  }
}

export async function runDueMonitoringTasks(
  env: Env,
  options: { now?: number; limit?: number } = {},
): Promise<{ attempted: number; results: RunOutcome[] }> {
  const limit = Number.isInteger(options.limit)
    ? Math.min(MAX_DUE_BATCH_LIMIT, Math.max(1, options.limit!))
    : DUE_BATCH_LIMIT;
  const now = new Date(options.now ?? Date.now()).toISOString();
  const dueRows = await queryAll<MonitoringTaskRow>(
    env.DB,
    `SELECT t.* FROM monitoring_tasks t JOIN flows f ON f.id = t.flow_id
     WHERE t.state = 'active' AND f.archived_at IS NULL AND f.monitoring = 1
       AND (t.lease_until IS NULL OR t.lease_until <= ?)
       AND (t.last_run_at IS NULL OR julianday(t.last_run_at) + t.interval_minutes / 1440.0 <= julianday(?))
     ORDER BY COALESCE(t.last_run_at, ''), t.id LIMIT ?`,
    [now, now, limit],
  );
  let results: RunOutcome[] = [];
  for (let offset = 0; offset < dueRows.length; offset += DUE_CONCURRENCY) {
    results = [
      ...results,
      ...(await Promise.all(
        dueRows
          .slice(offset, offset + DUE_CONCURRENCY)
          .map((task) => runMonitoringTask(env, task, { source: "cron", now: options.now })),
      )),
    ];
  }
  return { attempted: results.length, results };
}
