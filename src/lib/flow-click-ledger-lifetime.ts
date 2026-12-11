import { VALID_RECEIPT } from "./flow-click-ledger-store";
import { executeBatch, prepareStmt } from "../infra/db";
import {
  FLOW_CLICK_HOUR_MS,
  flowClickDeadline,
  flowClickId,
  ledgerNumber,
  ledgerTime,
  validFlowClickScope,
  type FlowClickLedgerScope,
} from "./flow-click-ledger-query";

export interface FlowClickLifetimeFlow {
  flowId: string;
  /** The Flow's actual D1 created_at, never deployment time or a caller guess. */
  createdAt: string;
}
const CHUNK_SIZE = 40;
export const MAX_LIFETIME_FLOWS = 1000;

export function validLifetimeFlows(flows: readonly FlowClickLifetimeFlow[]): boolean {
  return (
    Array.isArray(flows) &&
    flows.length <= MAX_LIFETIME_FLOWS &&
    flows.every((flow) => flow && flowClickId(flow.flowId) && typeof flow.createdAt === "string") &&
    new Set(flows.map((flow) => flow.flowId)).size === flows.length
  );
}

/** One D1 read transaction checks each Flow's own creation boundary. No click-path writes. */
export async function readFlowLifetimeCounts(
  db: Pick<D1Database, "prepare" | "batch"> | undefined,
  scope: FlowClickLedgerScope,
  flows: readonly FlowClickLifetimeFlow[],
  options: { nowMs: number; timeoutMs: number },
): Promise<ReadonlyMap<string, number | null> | null> {
  const { nowMs, timeoutMs } = options;
  if (!validFlowClickScope(scope) || !validLifetimeFlows(flows) || !Number.isFinite(nowMs) || !(timeoutMs > 0))
    return null;
  const cutoffMs = Math.floor(nowMs / FLOW_CLICK_HOUR_MS) * FLOW_CLICK_HOUR_MS;
  const cutoff = new Date(cutoffMs).toISOString();
  const counts = new Map<string, number | null>(flows.map((flow) => [flow.flowId, null]));
  const pending: { flowId: string; since: string; expected: number }[] = [];
  for (const flow of flows) {
    if (!ledgerTime(flow.createdAt) || Date.parse(flow.createdAt) > nowMs) continue;
    const sinceMs = Math.floor(Date.parse(flow.createdAt) / FLOW_CLICK_HOUR_MS) * FLOW_CLICK_HOUR_MS;
    const expected = (cutoffMs - sinceMs) / FLOW_CLICK_HOUR_MS;
    if (expected === 0) counts.set(flow.flowId, 0);
    else pending.push({ flowId: flow.flowId, since: new Date(sinceMs).toISOString(), expected });
  }
  if (!pending.length) return counts;
  if (typeof db?.prepare !== "function" || typeof db?.batch !== "function") return counts;
  try {
    const chunks = Array.from({ length: Math.ceil(pending.length / CHUNK_SIZE) }, (_, index) =>
      pending.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE),
    );
    const statements = chunks.map((chunk) => {
      const earliest = chunk.reduce((value, flow) => (flow.since < value ? flow.since : value), cutoff);
      // Materialize receipt validation once per chunk, instead of once per Flow/hour pair.
      return prepareStmt(
        db,
        `WITH requested(flow_id,since_hour) AS (VALUES ${chunk.map(() => "(?,?)").join(",")}),
        valid_hours AS MATERIALIZED (
          SELECT h.hour_start_utc,s.id FROM flow_click_ledger_hours h
          JOIN flow_click_ledger_snapshots s ON s.id=h.published_snapshot_id
          WHERE h.resource_role=? AND h.campaign_id=? AND h.hour_start_utc>=? AND h.hour_start_utc<? AND ${VALID_RECEIPT}
        )
        SELECT r.flow_id AS flowId,
          (SELECT COUNT(*) FROM valid_hours vh WHERE vh.hour_start_utc>=r.since_hour) AS coveredHours,
          (SELECT COALESCE(SUM(v.clicks),0) FROM valid_hours vh
            JOIN flow_click_ledger_counts v ON v.snapshot_id=vh.id AND v.flow_id=r.flow_id
            WHERE vh.hour_start_utc>=r.since_hour) AS clicks
        FROM requested r`,
        [...chunk.flatMap((flow) => [flow.flowId, flow.since]), scope.resourceRole, scope.campaignId, earliest, cutoff],
      );
    });
    const results = await flowClickDeadline(executeBatch(db, statements), timeoutMs);
    if (results.length !== chunks.length) return null;
    for (let index = 0; index < chunks.length; index++) {
      const result = results[index];
      const requested = new Map(chunks[index].map((flow) => [flow.flowId, flow]));
      if (result?.success !== true || !Array.isArray(result.results) || result.results.length !== requested.size)
        return null;
      const seen = new Set<string>();
      for (const row of result.results as Record<string, unknown>[]) {
        if (!row || typeof row.flowId !== "string" || !requested.has(row.flowId) || seen.has(row.flowId)) return null;
        seen.add(row.flowId);
        const covered = ledgerNumber(row.coveredHours);
        const total = ledgerNumber(row.clicks);
        const expected = requested.get(row.flowId)!.expected;
        if (
          covered === null ||
          !Number.isSafeInteger(covered) ||
          covered > expected ||
          total === null ||
          (covered === 0 && total !== 0)
        )
          return null;
        if (covered === expected) counts.set(row.flowId, total);
      }
    }
    return counts;
  } catch {
    return null;
  }
}
