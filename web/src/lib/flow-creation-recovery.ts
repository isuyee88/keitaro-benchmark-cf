import { monitoringTaskFormError, type monitoringTaskPayload, taskToForm } from "./monitoring-task-form";

export type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type TaskPayload = ReturnType<typeof monitoringTaskPayload>;

export interface PendingFlowPayload extends Record<string, unknown> {
  campaign_id: string | null;
  create_request_id: string;
  name: string;
  monitoring_tasks: TaskPayload[];
  rows: Record<string, unknown>[];
  landing_pool: Record<string, unknown>[];
  offer_pool: Record<string, unknown>[];
}

export interface Recovery {
  payload: PendingFlowPayload | null;
  error: string;
  submissionId?: string;
}

interface RecoveryRecord {
  version: 2;
  scope: string;
  payload: PendingFlowPayload;
  submissionId: string;
}

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const keyFor = (scope: string) => `flow-creation:v2:${scope}`;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const nullableString = (value: unknown) => value === null || typeof value === "string";
const validCampaignScope = (campaignId: string) =>
  campaignId.length > 0 && campaignId.trim() === campaignId && !/[:\s\u0000-\u001f\u007f]/.test(campaignId);

export function standaloneFlowCreationScope(): string {
  return "standalone";
}

export function inlineFlowCreationScope(campaignId: string): string {
  if (!validCampaignScope(campaignId)) throw new Error("A valid Campaign is required for the inline recovery scope.");
  return `inline:${campaignId}`;
}

function validScope(scope: string): boolean {
  return scope === "standalone" || (scope.startsWith("inline:") && validCampaignScope(scope.slice(7)));
}

function task(value: unknown): value is TaskPayload {
  if (!object(value)) return false;
  const stringFields = ["target_type", "target_value", "condition_type", "action_type", "alternative_urls", "state"];
  const keys = [...stringFields, "condition_value", "action_value", "interval_minutes", "scan_page"];
  if (
    Object.keys(value).some((key) => !keys.includes(key)) ||
    !stringFields.every((key) => typeof value[key] === "string") ||
    !nullableString(value.condition_value) ||
    !nullableString(value.action_value) ||
    typeof value.interval_minutes !== "number" ||
    !Number.isInteger(value.interval_minutes) ||
    (value.scan_page !== 0 && value.scan_page !== 1)
  )
    return false;
  return monitoringTaskFormError(taskToForm(value as TaskPayload)) === "";
}

function pendingPayload(value: unknown, scope: string): value is PendingFlowPayload {
  if (!object(value)) return false;
  return (
    nullableString(value.campaign_id) &&
    (scope === "standalone" || value.campaign_id === scope.slice(7)) &&
    typeof value.create_request_id === "string" &&
    UUID.test(value.create_request_id) &&
    typeof value.name === "string" &&
    Array.isArray(value.monitoring_tasks) &&
    value.monitoring_tasks.length <= 50 &&
    value.monitoring_tasks.every(task) &&
    ["rows", "landing_pool", "offer_pool"].every((key) => Array.isArray(value[key]) && value[key].every(object))
  );
}

function recoveryRecord(value: unknown, scope: string): value is RecoveryRecord {
  return (
    object(value) &&
    value.version === 2 &&
    value.scope === scope &&
    typeof value.submissionId === "string" &&
    UUID.test(value.submissionId) &&
    pendingPayload(value.payload, scope)
  );
}

/** Keep only the original submitted request. A changed UI Campaign must never rewrite an uncertain request. */
export function saveFlowCreationRecovery(
  scope: string,
  payload: Record<string, unknown>,
  storage?: RecoveryStorage,
): string {
  if (!validScope(scope)) throw new Error("The Flow creation recovery scope is invalid.");
  if (!pendingPayload(payload, scope))
    throw new Error("The Flow creation does not match its recovery scope or Campaign.");
  try {
    const submissionId = crypto.randomUUID();
    (storage ?? window.sessionStorage).setItem(
      keyFor(scope),
      JSON.stringify({ version: 2, scope, payload, submissionId }),
    );
    return submissionId;
  } catch {
    throw new Error(
      "Could not preserve this creation in browser storage. No new request was sent. Enable session storage and retry.",
    );
  }
}

export function readFlowCreationRecovery(scope: string, storage?: RecoveryStorage): Recovery {
  if (!validScope(scope)) return { payload: null, error: "The Flow creation recovery scope is invalid." };
  let raw: string | null;
  try {
    raw = (storage ?? window.sessionStorage).getItem(keyFor(scope));
  } catch {
    return { payload: null, error: "Browser recovery storage is unavailable. Enable session storage and reload." };
  }
  if (raw === null) return { payload: null, error: "" };
  try {
    const entry: unknown = JSON.parse(raw);
    if (recoveryRecord(entry, scope)) return { payload: entry.payload, error: "", submissionId: entry.submissionId };
  } catch {
    // Preserve unknown outcomes: discarding a corrupt record could allow a duplicate creation.
  }
  return {
    payload: null,
    error: "A saved Flow creation could not be restored. Check its outcome before clearing this tab's recovery data.",
  };
}

export function clearFlowCreationRecovery(
  scope: string,
  expected: { requestId: string; submissionId: string },
  storage?: RecoveryStorage,
): void {
  if (!validScope(scope)) return;
  try {
    const currentStorage = storage ?? window.sessionStorage;
    const raw = currentStorage.getItem(keyFor(scope));
    if (raw === null) return;
    const current: unknown = JSON.parse(raw);
    if (
      recoveryRecord(current, scope) &&
      current.submissionId === expected.submissionId &&
      current.payload.create_request_id === expected.requestId
    )
      currentStorage.removeItem(keyFor(scope));
  } catch {
    // Retaining a confirmed request is safe: a later retry still uses its original idempotency key.
  }
}
