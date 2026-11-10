import { CLICK_AE_DATASETS, clickAeTable } from "./ae-dataset";

export const MAX_FLOW_CLICK_GROUPS = 1000;
export const FLOW_CLICK_LEDGER_TIMEOUT_MS = 4000;
export const FLOW_CLICK_HOUR_MS = 3_600_000;
// Our conservative backfill policy; this is not the Analytics Engine retention setting.
export const FLOW_CLICK_SOURCE_WINDOW_MS = 31 * 24 * FLOW_CLICK_HOUR_MS;
export interface FlowClickLedgerScope {
  resourceRole: "production" | "preview";
  campaignId: string;
}
export type FlowClickLedgerCode =
  | "invalid_scope"
  | "invalid_range"
  | "binding_missing"
  | "query_failed"
  | "source_invalid_response"
  | "source_range_unavailable"
  | "group_overflow"
  | "write_failed"
  | "superseded"
  | "timeout"
  | "publication_unknown"
  | "history_invalid_response";
export interface FlowClickGroup {
  flowId: string;
  clicks: number;
}
export interface FlowClickSource {
  groups: FlowClickGroup[];
  totalClicks: number;
  statistics: { elapsed_ms: number; rows_read: number; bytes_read: number };
}
export type FlowClickLedgerFailure = { ok: false; code: FlowClickLedgerCode };
export const ledgerFailure = (code: FlowClickLedgerCode): FlowClickLedgerFailure => ({ ok: false, code });

// Legacy opaque object IDs remain opaque; this module never guesses a migration mapping.
export const flowClickId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export function validFlowClickScope(scope: FlowClickLedgerScope): boolean {
  return (
    !!scope &&
    (scope.resourceRole === "production" || scope.resourceRole === "preview") &&
    flowClickId(scope.campaignId)
  );
}
export function ledgerTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}
export const ledgerHour = (value: unknown): value is string =>
  ledgerTime(value) && /^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/.test(value);
export function ledgerNumber(value: unknown): number | null {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(value))
  )
    return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= Number.MAX_SAFE_INTEGER ? parsed : null;
}
export const ledgerRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** One complete half-open hour; Analytics SQL already applies aggregate sample weights. */
export function buildFlowClickHourQuery(scope: FlowClickLedgerScope, hourStartUtc: string): AnalyticsSQLQuery {
  if (!validFlowClickScope(scope) || !ledgerHour(hourStartUtc)) throw new Error("Invalid Flow click ledger query");
  return {
    query: `SELECT blob3 AS flowId, COUNT() AS clicks
FROM ${clickAeTable(CLICK_AE_DATASETS[scope.resourceRole])}
WHERE index1 = $campaign AND timestamp >= $since AND timestamp < $until AND blob3 != ''
GROUP BY blob3 LIMIT ${MAX_FLOW_CLICK_GROUPS + 1}`,
    params: {
      campaign: scope.campaignId,
      since: hourStartUtc,
      until: new Date(Date.parse(hourStartUtc) + FLOW_CLICK_HOUR_MS).toISOString(),
    },
  };
}

export function decodeFlowClickGroups(value: unknown): { groups: FlowClickGroup[]; totalClicks: number } | null {
  if (!Array.isArray(value) || value.length > MAX_FLOW_CLICK_GROUPS) return null;
  const seen = new Set<string>();
  const groups: FlowClickGroup[] = [];
  let totalClicks = 0;
  for (const row of value) {
    if (!ledgerRecord(row) || !flowClickId(row.flowId) || seen.has(row.flowId)) return null;
    const clicks = ledgerNumber(row.clicks);
    if (clicks === null) return null;
    totalClicks += clicks;
    if (!Number.isFinite(totalClicks) || totalClicks > Number.MAX_SAFE_INTEGER) return null;
    seen.add(row.flowId);
    groups.push({ flowId: row.flowId, clicks });
  }
  return { groups, totalClicks };
}

/** An explicit successful empty envelope is the only source of a known empty hour. */
export function decodeFlowClickSource(value: unknown): { ok: true; source: FlowClickSource } | FlowClickLedgerFailure {
  if (
    !ledgerRecord(value) ||
    !Array.isArray(value.data) ||
    value.rows !== value.data.length ||
    !ledgerRecord(value.statistics)
  )
    return ledgerFailure("source_invalid_response");
  if (value.data.length > MAX_FLOW_CLICK_GROUPS) return ledgerFailure("group_overflow");
  const parsed = decodeFlowClickGroups(value.data);
  const elapsed = ledgerNumber(value.statistics.elapsed_ms);
  const read = ledgerNumber(value.statistics.rows_read);
  const bytes = ledgerNumber(value.statistics.bytes_read);
  if (!parsed || elapsed === null || read === null || bytes === null) return ledgerFailure("source_invalid_response");
  return { ok: true, source: { ...parsed, statistics: { elapsed_ms: elapsed, rows_read: read, bytes_read: bytes } } };
}

export class FlowClickLedgerTimeout extends Error {}
/** The binding has no cancellation API; a late result is never consumed by the caller. */
export async function flowClickDeadline<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new FlowClickLedgerTimeout()), Math.max(1, timeoutMs));
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
