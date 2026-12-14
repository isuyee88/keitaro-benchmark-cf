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

/** 待查 Flow 的准备：各自以本身的 created_at 整点边界为 since；跨小时为 0 的短路计数。 */
function lifetimePendingFlows(
  flows: readonly FlowClickLifetimeFlow[],
  nowMs: number,
  cutoff: string,
  cutoffMs: number,
): { counts: Map<string, number | null>; pending: { flowId: string; since: string; expected: number }[] } {
  const counts = new Map<string, number | null>(flows.map((flow) => [flow.flowId, null]));
  const pending: { flowId: string; since: string; expected: number }[] = [];
  for (const flow of flows) {
    if (!ledgerTime(flow.createdAt) || Date.parse(flow.createdAt) > nowMs) continue;
    const sinceMs = Math.floor(Date.parse(flow.createdAt) / FLOW_CLICK_HOUR_MS) * FLOW_CLICK_HOUR_MS;
    const expected = (cutoffMs - sinceMs) / FLOW_CLICK_HOUR_MS;
    if (expected === 0) counts.set(flow.flowId, 0);
    else pending.push({ flowId: flow.flowId, since: new Date(sinceMs).toISOString(), expected });
  }
  return { counts, pending };
}

/** 单 chunk 的阅读查询：requested 小时表 + 物化有效小时 + 覆盖/汇总。 */
function buildLifetimeChunkStatement(
  db: Pick<D1Database, "prepare" | "batch">,
  chunk: { flowId: string; since: string; expected: number }[],
  scope: FlowClickLedgerScope,
  cutoff: string,
): D1PreparedStatement {
  const earliest = chunk.reduce((value, flow) => (flow.since < value ? flow.since : value), cutoff);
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
}

/** chunk 响应的形状校验：success、数组、行数恰好等于请求数。 */
function chunkResponseOk(result: { success?: boolean; results?: unknown }, expectedRows: number): boolean {
  return !!result && result.success === true && Array.isArray(result.results) && result.results.length === expectedRows;
}

/** 覆盖率/计数一致：覆盖为整数且不超预期、计数非空且覆盖零时无计数。 */
function lifetimeRowCountsValid(covered: number | null, total: number | null, expected: number): boolean {
  return (
    covered !== null &&
    Number.isSafeInteger(covered) &&
    covered <= expected &&
    total !== null &&
    !(covered === 0 && total !== 0)
  );
}

/** 校验单个 chunk 的返回并把命中写入 counts；任何不一致 → false（整体作废）。 */
function mergeLifetimeChunk(
  result: { success?: boolean; results?: unknown },
  chunk: { flowId: string; since: string; expected: number }[],
  counts: Map<string, number | null>,
): boolean {
  if (!chunkResponseOk(result, chunk.length)) return false;
  const requested = new Map(chunk.map((flow) => [flow.flowId, flow]));
  const seen = new Set<string>();
  for (const row of result.results as Record<string, unknown>[]) {
    if (!row || typeof row.flowId !== "string" || !requested.has(row.flowId) || seen.has(row.flowId)) return false;
    seen.add(row.flowId);
    const covered = ledgerNumber(row.coveredHours);
    const total = ledgerNumber(row.clicks);
    const expected = requested.get(row.flowId)!.expected;
    if (!lifetimeRowCountsValid(covered, total, expected)) return false;
    if (covered === expected) counts.set(row.flowId, total);
  }
  return true;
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
  const { counts, pending } = lifetimePendingFlows(flows, nowMs, cutoff, cutoffMs);
  if (!pending.length) return counts;
  if (typeof db?.prepare !== "function" || typeof db?.batch !== "function") return counts;
  try {
    const chunks = Array.from({ length: Math.ceil(pending.length / CHUNK_SIZE) }, (_, index) =>
      pending.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE),
    );
    // Materialize receipt validation once per chunk, instead of once per Flow/hour pair.
    const statements = chunks.map((chunk) => buildLifetimeChunkStatement(db, chunk, scope, cutoff));
    const results = await flowClickDeadline(executeBatch(db, statements), timeoutMs);
    if (results.length !== chunks.length) return null;
    for (let index = 0; index < chunks.length; index++) {
      if (!mergeLifetimeChunk(results[index], chunks[index], counts)) return null;
    }
    return counts;
  } catch {
    return null;
  }
}
