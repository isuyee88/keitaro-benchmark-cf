import {
  PROGRESSION_DATASETS,
  PROGRESSION_PROBE_PREFIX,
  PROGRESSION_SCHEMA,
  progressionProbeId,
} from "../../shared/progression-contract";
import type { Env } from "../types";

export const PROGRESSION_QUERY_TIMEOUT_MS = 4000;
const WINDOW_MS = 5 * 60_000;
type DatasetRole = keyof typeof PROGRESSION_DATASETS;
type Failure =
  "environment_unknown" | "binding_missing" | "invalid_probe" | "invalid_response" | "query_failed" | "timeout";

export function progressionDataset(environment: string | undefined): DatasetRole | null {
  if (environment === "prod" || environment === "staging") return "production";
  if (environment === "preview") return "preview";
  return null;
}

export interface ProgressionInspection {
  queryState: "ready" | "unavailable";
  captureState: "not_enabled";
  datasetRole: DatasetRole | null;
  schema: typeof PROGRESSION_SCHEMA;
  checkedAt: string;
  window: { since: string; until: string };
  reason: Failure | null;
  probe?: { id: string; state: "pending" | "visible"; landingViews: number; offerVisits: number };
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

/** AE 信封形状：对象、data 恰 1 行、rows===1、statistics 对象。 */
function validEnvelope(
  result: unknown,
): result is Record<string, unknown> & { data: unknown[]; statistics: Record<string, unknown> } {
  return (
    record(result) &&
    Array.isArray(result.data) &&
    result.data.length === 1 &&
    result.rows === 1 &&
    record(result.statistics)
  );
}

/** 统计字段（elapsed_ms/rows_read/bytes_read）都须为合法非负 numeric。 */
function statsFieldsOk(statistics: Record<string, unknown>): boolean {
  return ["elapsed_ms", "rows_read", "bytes_read"].every((key) => numeric(statistics[key]) !== null);
}

/** events 与两个子计数对账（含 null 拒收与浮点容忍）。 */
function balancedCounts(events: number | null, landingViews: number | null, offerVisits: number | null): boolean {
  if (events === null || landingViews === null || offerVisits === null) return false;
  return Math.abs(events - landingViews - offerVisits) <= Math.max(1e-8, events * Number.EPSILON * 8);
}

/** Empty/malformed envelopes are not successful zero aggregates. SQL SUM(NULL) is
 * normalized only when a validated COUNT() explicitly establishes zero rows. */
function counts(result: unknown): { landingViews: number; offerVisits: number } | null {
  if (!validEnvelope(result)) return null;
  if (!statsFieldsOk(result.statistics)) return null;
  const row: unknown = result.data[0];
  if (!record(row)) return null;
  const events = numeric(row.events);
  const landingViews = events === 0 && row.landingViews === null ? 0 : numeric(row.landingViews);
  const offerVisits = events === 0 && row.offerVisits === null ? 0 : numeric(row.offerVisits);
  if (events === null || landingViews === null || offerVisits === null) return null;
  if (!balancedCounts(events, landingViews, offerVisits)) return null;
  return { landingViews, offerVisits };
}

class QueryTimeout extends Error {}

/** 单条参数化 SELECT（不重试、不写、不缓存成功、不带账号 token）。 */
function buildProgressionQuery(
  probeId: string | undefined,
  datasetRole: Exclude<ReturnType<typeof progressionDataset>, null>,
  window: { since: string; until: string },
): { query: string; params: Record<string, string> } {
  const query = `SELECT COUNT() AS events,
  SUM(CASE WHEN blob2 = $landing THEN 1 ELSE 0 END) AS landingViews,
  SUM(CASE WHEN blob2 = $offer THEN 1 ELSE 0 END) AS offerVisits
FROM events.analyticsEngine."${PROGRESSION_DATASETS[datasetRole]}"
WHERE timestamp >= $since AND timestamp < $until
  AND blob1 = $schema AND (blob2 = $landing OR blob2 = $offer)${probeId === undefined ? "" : "\n  AND blob12 = $generation"}
LIMIT 1`;
  return {
    query,
    params: {
      ...window,
      schema: PROGRESSION_SCHEMA,
      landing: "landing_view",
      offer: "offer_visit",
      ...(probeId === undefined ? {} : { generation: `${PROGRESSION_PROBE_PREFIX}${probeId}` }),
    },
  };
}

/** 探针载荷：双计数可见 → visible，否则 pending。 */
function probePayload(
  probeId: string,
  aggregate: { landingViews: number; offerVisits: number },
): { probe: { id: string; state: "visible" | "pending"; landingViews: number; offerVisits: number } } {
  return {
    probe: {
      id: probeId,
      state: aggregate.landingViews > 0 && aggregate.offerVisits > 0 ? "visible" : "pending",
      ...aggregate,
    },
  };
}

/** One parameterized SELECT; no retries, writes, cached success, or account token. */
export async function inspectProgression(
  env: Pick<Env, "ENVIRONMENT" | "ANALYTICS_SQL" | "PROGRESSION_AE">,
  probeId?: string,
  now = Date.now(),
): Promise<ProgressionInspection> {
  const datasetRole = progressionDataset(env.ENVIRONMENT);
  const window = { since: new Date(now - WINDOW_MS).toISOString(), until: new Date(now).toISOString() };
  const base = {
    captureState: "not_enabled",
    datasetRole,
    schema: PROGRESSION_SCHEMA,
    checkedAt: new Date(now).toISOString(),
    window,
  } as const;
  const unavailable = (reason: Failure): ProgressionInspection => ({ ...base, queryState: "unavailable", reason });
  if (!datasetRole) return unavailable("environment_unknown");
  if (probeId !== undefined && (datasetRole !== "preview" || !progressionProbeId.safeParse(probeId).success))
    return unavailable("invalid_probe");
  if (typeof env.ANALYTICS_SQL?.query !== "function" || typeof env.PROGRESSION_AE?.writeDataPoint !== "function")
    return unavailable("binding_missing");
  const { query, params } = buildProgressionQuery(probeId, datasetRole, window);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result: unknown = await Promise.race([
      env.ANALYTICS_SQL.query({ query, params }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new QueryTimeout()), PROGRESSION_QUERY_TIMEOUT_MS);
      }),
    ]);
    const aggregate = counts(result);
    if (!aggregate) return unavailable("invalid_response");
    return {
      ...base,
      queryState: "ready",
      reason: null,
      ...(probeId === undefined ? {} : probePayload(probeId, aggregate)),
    };
  } catch (error) {
    // Binding errors have no guaranteed dataset-not-materialized discriminator.
    // Do not parse message strings or expose SQL, account data, or credentials.
    return unavailable(error instanceof QueryTimeout ? "timeout" : "query_failed");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
