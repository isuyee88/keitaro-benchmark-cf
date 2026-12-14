import {
  buildFlowClickHourQuery,
  decodeFlowClickSource,
  FLOW_CLICK_HOUR_MS,
  FLOW_CLICK_LEDGER_TIMEOUT_MS,
  FLOW_CLICK_SOURCE_WINDOW_MS,
  flowClickDeadline,
  FlowClickLedgerTimeout,
  ledgerFailure,
  ledgerHour,
  validFlowClickScope,
  type FlowClickLedgerFailure,
  type FlowClickLedgerScope,
} from "./flow-click-ledger-query";
import { acquireFlowClickHour, publishFlowClickHour } from "./flow-click-ledger-store";
export { buildFlowClickHourQuery, MAX_FLOW_CLICK_GROUPS } from "./flow-click-ledger-query";
export type { FlowClickLedgerScope, FlowClickLedgerCode, FlowClickLedgerFailure } from "./flow-click-ledger-query";
export { readFlowClickHistory } from "./flow-click-ledger-store";
export type { FlowClickHistory, FlowClickHourReceipt } from "./flow-click-ledger-store";

/** 时间窗/超时校验：小时整点、now 有限、小时未到未来、timeout 在 [1, 上限]。 */
function ledgerRangeInvalid(hourStartUtc: string, now: number, timeoutMs: number): boolean {
  return (
    !ledgerHour(hourStartUtc) ||
    !Number.isFinite(now) ||
    Date.parse(hourStartUtc) + FLOW_CLICK_HOUR_MS > now ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > FLOW_CLICK_LEDGER_TIMEOUT_MS
  );
}

/** 绑定缺失：DB/AE 任一不可用。 */
function ledgerBindingsMissing(db: unknown, sql: unknown): boolean {
  const dbLike = db as { prepare?: unknown; batch?: unknown } | undefined;
  const sqlLike = sql as { query?: unknown } | undefined;
  return (
    typeof dbLike?.prepare !== "function" || typeof dbLike?.batch !== "function" || typeof sqlLike?.query !== "function"
  );
}

/** 获取小时槽 + 到期转换：超时→timeout，其余写失败→write_failed。 */
async function acquireLedgerSlot(
  db: Pick<D1Database, "prepare" | "batch">,
  scope: FlowClickLedgerScope,
  hourStartUtc: string,
  deadline: number,
): Promise<Awaited<ReturnType<typeof acquireFlowClickHour>> | FlowClickLedgerFailure> {
  try {
    return await flowClickDeadline(acquireFlowClickHour(db, scope, hourStartUtc), deadline - Date.now());
  } catch (error) {
    return ledgerFailure(error instanceof FlowClickLedgerTimeout ? "timeout" : "write_failed");
  }
}

/** 查询源小时 + 到期转换：超时→timeout，其余查询失败→query_failed。 */
async function queryLedgerSource(
  sql: Pick<AnalyticsSQLBinding, "query">,
  scope: FlowClickLedgerScope,
  hourStartUtc: string,
  deadline: number,
): Promise<ReturnType<typeof decodeFlowClickSource> | FlowClickLedgerFailure> {
  try {
    return decodeFlowClickSource(
      await flowClickDeadline(sql.query(buildFlowClickHourQuery(scope, hourStartUtc)), deadline - Date.now()),
    );
  } catch (error) {
    return ledgerFailure(error instanceof FlowClickLedgerTimeout ? "timeout" : "query_failed");
  }
}

/** No entry-path writes. One source query, no automatic retries, one atomic hour publication. */
export async function rollupFlowClickHour(
  env: { DB?: Pick<D1Database, "prepare" | "batch">; ANALYTICS_SQL?: Pick<AnalyticsSQLBinding, "query"> },
  scope: FlowClickLedgerScope,
  hourStartUtc: string,
  options: { nowMs?: number; timeoutMs?: number } = {},
): Promise<Awaited<ReturnType<typeof publishFlowClickHour>> | FlowClickLedgerFailure> {
  if (!validFlowClickScope(scope)) return ledgerFailure("invalid_scope");
  const now = options.nowMs ?? Date.now();
  const timeoutMs = options.timeoutMs ?? FLOW_CLICK_LEDGER_TIMEOUT_MS;
  if (ledgerRangeInvalid(hourStartUtc, now, timeoutMs)) return ledgerFailure("invalid_range");
  if (Date.parse(hourStartUtc) < now - FLOW_CLICK_SOURCE_WINDOW_MS) return ledgerFailure("source_range_unavailable");
  const db = env?.DB;
  const sql = env?.ANALYTICS_SQL;
  if (ledgerBindingsMissing(db, sql)) return ledgerFailure("binding_missing");
  const deadline = Date.now() + timeoutMs;
  const acquired = await acquireLedgerSlot(db!, scope, hourStartUtc, deadline);
  if (!("lease" in acquired)) return acquired;
  if (Date.now() >= deadline) return ledgerFailure("timeout");
  const source = await queryLedgerSource(sql!, scope, hourStartUtc, deadline);
  if (!("source" in source)) return source;
  if (Date.now() >= deadline) return ledgerFailure("timeout");
  try {
    return await flowClickDeadline(publishFlowClickHour(db!, acquired.lease, source.source), deadline - Date.now());
  } catch {
    // A lost acknowledgement cannot prove that the atomic D1 transaction did not commit.
    return ledgerFailure("publication_unknown");
  }
}
