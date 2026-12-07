import type { Env } from "../types";
import { flowClickCountTtlMs } from "./env-tuning";
import { edgeCache } from "./edge-cache";
import { clickAeDataset, clickAeTable } from "./ae-dataset";
import { readFlowLifetimeCounts, validLifetimeFlows, type FlowClickLifetimeFlow } from "./flow-click-ledger-lifetime";
import { FLOW_CLICK_HOUR_MS, flowClickId, ledgerNumber } from "./flow-click-ledger-query";

export interface FlowClickCounts {
  per_hour: number;
  rolling_24h: number;
  all_time: number | null;
}
export type FlowClickCountMap = ReadonlyMap<string, FlowClickCounts>;
export const ZERO_FLOW_CLICKS: FlowClickCounts = Object.freeze({ per_hour: 0, rolling_24h: 0, all_time: null });
const MAX_ROWS = 1000;

function parseRows(
  value: unknown,
  cached: boolean,
  requireTail: boolean,
): Map<string, FlowClickCounts & { tail: number }> | null {
  if (!Array.isArray(value) || value.length > MAX_ROWS) return null;
  const counts = new Map<string, FlowClickCounts & { tail: number }>();
  for (const row of value) {
    if (!row || typeof row !== "object" || !flowClickId(row.flowId) || counts.has(row.flowId)) return null;
    const per_hour = ledgerNumber(row.per_hour);
    const rolling_24h = ledgerNumber(row.rolling_24h);
    const tail = cached || !requireTail ? 0 : ledgerNumber(row.tail);
    const all_time = cached && row.all_time !== null ? ledgerNumber(row.all_time) : null;
    if (
      per_hour === null ||
      rolling_24h === null ||
      tail === null ||
      per_hour > rolling_24h ||
      tail > per_hour ||
      (all_time !== null && all_time < rolling_24h) ||
      (cached && row.all_time !== null && all_time === null)
    )
      return null;
    counts.set(row.flowId, { per_hour, rolling_24h, all_time, tail });
  }
  return counts;
}

export interface FlowClickCountOptions {
  /** Live routing must not reuse or publish cross-request KV count estimates. */
  bypassCache?: boolean;
  now?: number;
  deadlineMs?: number;
  waitUntil?: (task: Promise<unknown>) => void;
  lifetimeFlows?: readonly FlowClickLifetimeFlow[];
}

/** Short-window AE estimates plus receipt-backed permanent history; unknown lifetime stays null. */
export async function fetchFlowClickCounts(
  env: Pick<Env, "ANALYTICS_SQL" | "ENVIRONMENT" | "FLOW_CLICK_COUNT_TTL_MS"> & Partial<Pick<Env, "DB">>,
  campaignId: string,
  options: FlowClickCountOptions = {},
): Promise<FlowClickCountMap | null> {
  const now = options.now ?? Date.now();
  const deadlineMs = options.deadlineMs ?? 1500;
  if (
    !flowClickId(campaignId) ||
    !Number.isFinite(now) ||
    !Number.isFinite(deadlineMs) ||
    deadlineMs < 1 ||
    deadlineMs > 1500
  )
    return null;
  const flows = options.lifetimeFlows ?? [];
  if (!validLifetimeFlows(flows)) return null;
  const deadline = Date.now() + deadlineMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const operation = async (): Promise<FlowClickCountMap | null> => {
    const identity = flows.length
      ? [
          ...new Uint8Array(
            await crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(JSON.stringify([...flows].sort((a, b) => a.flowId.localeCompare(b.flowId)))),
            ),
          ),
        ]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("")
      : "short";
    const cacheKey = `flow-click-counts:v3:${clickAeDataset(env.ENVIRONMENT)}:${encodeURIComponent(campaignId)}:${identity}`;
    if (expired) return null;
    const statsCache = options.bypassCache ? undefined : edgeCache();
    if (statsCache) {
      try {
        const raw = await statsCache.get(cacheKey);
        if (raw && raw.length <= 1024 * 1024) {
          const cached = JSON.parse(raw);
          if (Number.isFinite(cached.at) && cached.at <= now && now - cached.at < flowClickCountTtlMs(env)) {
            const parsed = parseRows(cached.data, true, false);
            if (parsed && flows.every((flow) => parsed.has(flow.flowId)))
              return new Map([...parsed].map(([id, { tail: _, ...count }]) => [id, count]));
          }
        }
      } catch {
        /* A cache outage cannot establish a count. */
      }
    }
    if (expired) return null;
    const tail = new Date(Math.floor(now / FLOW_CLICK_HOUR_MS) * FLOW_CLICK_HOUR_MS).toISOString();
    // One request-level AE query supplies both short windows and the disjoint live tail.
    // Analytics SQL applies sampling itself; never multiply _sample_interval.
    const [result, lifetime] = await Promise.all([
      env.ANALYTICS_SQL.query({
        query: `SELECT blob3 AS flowId,
          SUM(CASE WHEN timestamp >= $hour THEN 1 ELSE 0 END) AS per_hour,
          SUM(CASE WHEN timestamp >= $day THEN 1 ELSE 0 END) AS rolling_24h,
          SUM(CASE WHEN timestamp >= $tail THEN 1 ELSE 0 END) AS tail
          FROM ${clickAeTable(clickAeDataset(env.ENVIRONMENT))}
          WHERE index1 = $campaign AND timestamp >= $day AND timestamp < $until AND blob3 != ''
          GROUP BY blob3 LIMIT ${MAX_ROWS + 1}`,
        params: {
          campaign: campaignId,
          hour: new Date(now - FLOW_CLICK_HOUR_MS).toISOString(),
          day: new Date(now - 86_400_000).toISOString(),
          tail,
          until: new Date(now).toISOString(),
        },
      }),
      flows.length
        ? readFlowLifetimeCounts(
            env.DB,
            { resourceRole: env.ENVIRONMENT === "preview" ? "preview" : "production", campaignId },
            flows,
            { nowMs: now, timeoutMs: Math.max(1, deadline - Date.now()) },
          )
        : Promise.resolve(null),
    ]);
    if (expired) return null;
    const parsed = parseRows(result?.data, false, flows.length > 0);
    if (!parsed) return null;
    for (const flow of flows) {
      const live = parsed.get(flow.flowId) ?? { ...ZERO_FLOW_CLICKS, tail: 0 };
      const historical = lifetime?.get(flow.flowId);
      const total = typeof historical === "number" ? historical + live.tail : null;
      parsed.set(flow.flowId, {
        ...live,
        all_time:
          total !== null && Number.isFinite(total) && total <= Number.MAX_SAFE_INTEGER && total >= live.rolling_24h
            ? total
            : null,
      });
    }
    const counts = new Map([...parsed].map(([id, { tail: _, ...count }]) => [id, count]));
    if (statsCache) {
      const data = [...counts].map(([flowId, count]) => ({ flowId, ...count }));
      const write = statsCache.put(cacheKey, JSON.stringify({ at: now, data }), { expirationTtl: 60 }).catch(() => {});
      if (options.waitUntil) options.waitUntil(write);
      else await write;
    }
    return counts;
  };
  try {
    return await Promise.race([
      operation().catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          expired = true;
          resolve(null);
        }, deadlineMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
