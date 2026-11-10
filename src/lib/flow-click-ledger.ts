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
  if (
    !ledgerHour(hourStartUtc) ||
    !Number.isFinite(now) ||
    Date.parse(hourStartUtc) + FLOW_CLICK_HOUR_MS > now ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > FLOW_CLICK_LEDGER_TIMEOUT_MS
  )
    return ledgerFailure("invalid_range");
  if (Date.parse(hourStartUtc) < now - FLOW_CLICK_SOURCE_WINDOW_MS)
    return ledgerFailure("source_range_unavailable");
  const db = env?.DB;
  const sql = env?.ANALYTICS_SQL;
  if (typeof db?.prepare !== "function" || typeof db?.batch !== "function" || typeof sql?.query !== "function")
    return ledgerFailure("binding_missing");
  const deadline = Date.now() + timeoutMs;
  let acquired: Awaited<ReturnType<typeof acquireFlowClickHour>>;
  try {
    acquired = await flowClickDeadline(acquireFlowClickHour(db, scope, hourStartUtc), deadline - Date.now());
  } catch (error) {
    return ledgerFailure(error instanceof FlowClickLedgerTimeout ? "timeout" : "write_failed");
  }
  if (!acquired.ok) return acquired;
  let source: ReturnType<typeof decodeFlowClickSource>;
  try {
    if (Date.now() >= deadline) return ledgerFailure("timeout");
    source = decodeFlowClickSource(
      await flowClickDeadline(sql.query(buildFlowClickHourQuery(scope, hourStartUtc)), deadline - Date.now()),
    );
  } catch (error) {
    return ledgerFailure(error instanceof FlowClickLedgerTimeout ? "timeout" : "query_failed");
  }
  if (!source.ok) return source;
  if (Date.now() >= deadline) return ledgerFailure("timeout");
  try {
    return await flowClickDeadline(publishFlowClickHour(db, acquired.lease, source.source), deadline - Date.now());
  } catch {
    // A lost acknowledgement cannot prove that the atomic D1 transaction did not commit.
    return ledgerFailure("publication_unknown");
  }
}
