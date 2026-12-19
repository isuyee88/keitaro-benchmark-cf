import { PROGRESSION_DATASETS, PROGRESSION_SCHEMA } from "../../shared/progression-contract";
import {
  progressionReportRequestSchema,
  type ProgressionRange,
  type ProgressionScope,
} from "../../shared/progression-report-contract";

export const PROGRESSION_REPORT_TIMEOUT_MS = 4000;
type DatasetRole = keyof typeof PROGRESSION_DATASETS;
type PrefixPolicy = "business" | "probe_include" | "probe_exclude";
export interface ProgressionAggregate {
  events: number;
  lpViews: number;
  lpClicks: number;
  offerVisits: number;
}
export interface ProgressionStatistics {
  elapsed_ms: number;
  rows_read: number;
  bytes_read: number;
}
export type ProgressionAggregateRead =
  | { queryState: "ready"; reason: null; aggregate: ProgressionAggregate; statistics: ProgressionStatistics }
  | {
      queryState: "unavailable";
      reason: "binding_missing" | "invalid_response" | "query_failed" | "timeout";
      aggregate: null;
      statistics: null;
    };

/** Dataset/schema/SQL shape are server-owned. LIMIT1 bounds output, not scan cost. */
export function buildProgressionAggregateQuery(
  role: DatasetRole,
  scope: ProgressionScope,
  range: ProgressionRange,
  generation: string,
  policy: PrefixPolicy = "business",
): AnalyticsSQLQuery {
  if (
    !Object.hasOwn(PROGRESSION_DATASETS, role) ||
    !progressionReportRequestSchema.safeParse({ ...scope, ...range }).success ||
    !/^[A-Za-z0-9:_-]{1,128}$/.test(generation)
  )
    throw new Error("invalid progression query context");
  return {
    query: `SELECT COUNT() AS events,
  SUM(CASE WHEN blob2 = $landing THEN 1 ELSE 0 END) AS lpViews,
  SUM(CASE WHEN blob2 = $offer AND double2 = 1 THEN 1 ELSE 0 END) AS lpClicks,
  SUM(CASE WHEN blob2 = $offer THEN 1 ELSE 0 END) AS offerVisits
FROM events.analyticsEngine."${PROGRESSION_DATASETS[role]}"
WHERE timestamp >= $since AND timestamp < $until
  AND index1 = $campaignId AND blob5 = $flowId
  AND blob1 = $schema AND (blob2 = $landing OR blob2 = $offer)
  AND blob12 = $generation${policy === "business" ? "" : "\n  AND blob12 LIKE $probePrefix"}${policy === "probe_include" ? "" : "\n  AND blob12 NOT LIKE $probePrefix"}
LIMIT 1`,
    params: {
      ...scope,
      ...range,
      schema: PROGRESSION_SCHEMA,
      landing: "landing_view",
      offer: "offer_visit",
      generation,
      probePrefix: "probe:%",
    },
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function numeric(value: unknown): number | null {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(value))
  )
    return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= Number.MAX_SAFE_INTEGER ? number : null;
}

/** AE 信封形状：对象、data 恰 1 行、rows===1、statistics 与首行均对象。 */
function validAggregateEnvelope(
  value: unknown,
): value is Record<string, unknown> & { data: unknown[]; statistics: Record<string, unknown> } {
  return (
    record(value) &&
    Array.isArray(value.data) &&
    value.data.length === 1 &&
    value.rows === 1 &&
    record(value.statistics) &&
    record(value.data[0])
  );
}

/** 统计字段读取：elapsed/rows_read/bytes_read 全须 numeric。 */
function readProgressionStatistics(
  stats: Record<string, unknown>,
): { elapsed_ms: number; rows_read: number; bytes_read: number } | null {
  const elapsed = numeric(stats.elapsed_ms);
  const rows = numeric(stats.rows_read);
  const bytes = numeric(stats.bytes_read);
  if (elapsed === null || rows === null || bytes === null) return null;
  return { elapsed_ms: elapsed, rows_read: rows, bytes_read: bytes };
}

/** 行级计数读取：events 与三子计数；零 events 时 SQL-null SUM 归一为 0。 */
function readProgressionSums(row: Record<string, unknown>): {
  events: number;
  lpViews: number;
  lpClicks: number;
  offerVisits: number;
} | null {
  const events = numeric(row.events);
  const sum = (key: string) => (events === 0 && row[key] === null ? 0 : numeric(row[key]));
  const lpViews = sum("lpViews");
  const lpClicks = sum("lpClicks");
  const offerVisits = sum("offerVisits");
  if (events === null || lpViews === null || lpClicks === null || offerVisits === null) return null;
  return { events, lpViews, lpClicks, offerVisits };
}

/** 聚合一致性：events 对账、clicks≤visits、零事件零子计、零 visits 零 clicks、CTR 有限。 */
function aggregateConsistent(s: { events: number; lpViews: number; lpClicks: number; offerVisits: number }): boolean {
  const tolerance = Math.max(1e-8, s.events * Number.EPSILON * 8);
  if (Math.abs(s.events - s.lpViews - s.offerVisits) > tolerance) return false;
  if (s.lpClicks - s.offerVisits > tolerance) return false;
  if (s.events === 0 && (s.lpViews !== 0 || s.lpClicks !== 0 || s.offerVisits !== 0)) return false;
  if (s.offerVisits === 0 && s.lpClicks !== 0) return false;
  return !(s.lpViews > 0 && !Number.isFinite((100 * s.lpClicks) / s.lpViews));
}

/** Validate COUNT before normalizing SQL-null SUMs; missing/malformed is never0. */
export function decodeProgressionAggregate(
  value: unknown,
): { aggregate: ProgressionAggregate; statistics: ProgressionStatistics } | null {
  if (!validAggregateEnvelope(value)) return null;
  const statistics = readProgressionStatistics(value.statistics);
  if (!statistics) return null;
  const row = value.data[0] as Record<string, unknown>;
  const sums = readProgressionSums(row);
  if (!sums || !aggregateConsistent(sums)) return null;
  return {
    aggregate: { events: sums.events, lpViews: sums.lpViews, lpClicks: sums.lpClicks, offerVisits: sums.offerVisits },
    statistics,
  };
}

export function deriveProgressionMetrics(aggregate: ProgressionAggregate) {
  return {
    lpViews: aggregate.lpViews,
    lpClicks: aggregate.lpClicks,
    lpCtr: aggregate.lpViews === 0 ? null : (100 * aggregate.lpClicks) / aggregate.lpViews,
    offerVisits: aggregate.offerVisits,
  };
}
class ProgressionReadTimeout extends Error {}

/** One binding SELECT, no retry/cache/token/writer. Timeout cannot cancel backend scan. */
export async function readProgressionAggregate(
  sql: AnalyticsSQLBinding | undefined,
  role: DatasetRole,
  scope: ProgressionScope,
  range: ProgressionRange,
  generation: string,
  policy: PrefixPolicy = "business",
): Promise<ProgressionAggregateRead> {
  const unavailable = (
    reason: "binding_missing" | "invalid_response" | "query_failed" | "timeout",
  ): ProgressionAggregateRead => ({ queryState: "unavailable", reason, aggregate: null, statistics: null });
  if (typeof sql?.query !== "function") return unavailable("binding_missing");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = buildProgressionAggregateQuery(role, scope, range, generation, policy);
    const result: unknown = await Promise.race([
      sql.query(query),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new ProgressionReadTimeout()), PROGRESSION_REPORT_TIMEOUT_MS);
      }),
    ]);
    const decoded = decodeProgressionAggregate(result);
    return decoded ? { queryState: "ready", reason: null, ...decoded } : unavailable("invalid_response");
  } catch (error) {
    return unavailable(error instanceof ProgressionReadTimeout ? "timeout" : "query_failed");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
