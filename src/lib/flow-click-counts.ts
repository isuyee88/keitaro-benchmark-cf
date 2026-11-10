import type { LimitClicksWindow } from "../../shared/flow-filters";
import type { Env } from "../types";
import { clickAeDataset, clickAeTable } from "./ae-dataset";

export type FlowClickCounts = Readonly<Record<LimitClicksWindow, number>>;
export type FlowClickCountMap = ReadonlyMap<string, FlowClickCounts>;
export const ZERO_FLOW_CLICKS: FlowClickCounts = Object.freeze({ per_hour: 0, rolling_24h: 0, all_time: 0 });
const MAX_ROWS = 1000;
const CACHE_AGE_MS = 5000;

function parseRows(value: unknown): Map<string, FlowClickCounts> | null {
  if (!Array.isArray(value) || value.length > MAX_ROWS) return null;
  const counts = new Map<string, FlowClickCounts>();
  for (const row of value) {
    if (
      !row ||
      typeof row !== "object" ||
      typeof row.flowId !== "string" ||
      row.flowId.length > 128 ||
      counts.has(row.flowId)
    )
      return null;
    const windows = [row.per_hour, row.rolling_24h, row.all_time];
    if (
      windows.some((count) => (typeof count !== "string" && typeof count !== "number") || String(count).trim() === "")
    )
      return null;
    const [per_hour, rolling_24h, all_time] = windows.map(Number);
    if (
      [per_hour, rolling_24h, all_time].some(
        (count) => !Number.isFinite(count) || count < 0 || count > Number.MAX_SAFE_INTEGER,
      ) ||
      per_hour > rolling_24h ||
      rolling_24h > all_time
    )
      return null;
    counts.set(row.flowId, { per_hour, rolling_24h, all_time });
  }
  return counts;
}

/** Sample-aware soft limits. all_time is the retained Analytics Engine dataset, never a claimed lifetime ledger. */
export async function fetchFlowClickCounts(
  env: Pick<Env, "ANALYTICS_SQL" | "ENVIRONMENT"> & Partial<Pick<Env, "AE_STATS_CACHE">>,
  campaignId: string,
  options: { now?: number; deadlineMs?: number; waitUntil?: (task: Promise<unknown>) => void } = {},
): Promise<FlowClickCountMap | null> {
  const now = options.now ?? Date.now();
  const cacheKey = `flow-click-counts:v2:${clickAeDataset(env.ENVIRONMENT)}:${encodeURIComponent(campaignId)}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const operation = async (): Promise<FlowClickCountMap | null> => {
    if (env.AE_STATS_CACHE) {
      try {
        const raw = await env.AE_STATS_CACHE.get(cacheKey);
        if (raw && raw.length <= 1024 * 1024) {
          const cached = JSON.parse(raw);
          if (Number.isFinite(cached.at) && cached.at <= now && now - cached.at < CACHE_AGE_MS) {
            const parsed = parseRows(cached.data);
            if (parsed) return parsed;
          }
        }
      } catch {
        /* Cache failures do not establish a count. */
      }
    }
    if (expired) return null;
    // Analytics SQL automatically applies adaptive sample weights to COUNT/SUM.
    // Multiplying by _sample_interval here would apply sampling twice.
    const result = await env.ANALYTICS_SQL.query({
      query: `SELECT blob3 AS flowId,
        SUM(CASE WHEN timestamp >= $hour THEN 1 ELSE 0 END) AS per_hour,
        SUM(CASE WHEN timestamp >= $day THEN 1 ELSE 0 END) AS rolling_24h,
        COUNT(*) AS all_time
        FROM ${clickAeTable(clickAeDataset(env.ENVIRONMENT))}
        WHERE index1 = $campaign AND timestamp <= $until
        GROUP BY blob3 LIMIT ${MAX_ROWS + 1}`,
      params: {
        campaign: campaignId,
        hour: new Date(now - 3_600_000).toISOString(),
        day: new Date(now - 86_400_000).toISOString(),
        until: new Date(now).toISOString(),
      },
    });
    if (expired) return null;
    const parsed = parseRows(result?.data);
    if (!parsed) return null;
    if (env.AE_STATS_CACHE) {
      const write = env.AE_STATS_CACHE.put(cacheKey, JSON.stringify({ at: now, data: result.data }), {
        expirationTtl: 60,
      }).catch(() => {});
      if (options.waitUntil) options.waitUntil(write);
      else await write;
    }
    return parsed;
  };
  try {
    return await Promise.race([
      operation().catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          expired = true;
          resolve(null);
        }, options.deadlineMs ?? 1500);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
