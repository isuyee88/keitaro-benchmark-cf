// routes/system-status.ts —— M6.4 Maintenance → Status 弹层的数据源。
// 只读；把 Cloudflare 栈映射成参考 Status 的「运行时 + 计数 + 组件」结构。
// 诚实边界：Workers 不暴露磁盘/CPU/内存/uptime，因此不伪造这些字段。
import { Hono } from "hono";

import type { Env } from "../types";
import { BLOCKED_INDEX_EXCLUSION, clickAeDataset, clickAeTable } from "../lib/ae-dataset";
import { getCacheTelemetrySnapshot } from "../lib/cache-telemetry";
import { CACHE_TTL } from "../lib/cache";
import { edgeCache } from "../lib/edge-cache";
import { readKvJson, writeKvJson } from "../lib/kv-store";

export const systemStatus = new Hono<{ Bindings: Env }>();

const CLICKS_ROLLED_CACHE_KEY = "status:clicks_rolled:v1";
// #753-C4：Status 聚合（conversions / rollup_runs / 实体 COUNT / click_stats_hourly SUM）走 Cache API
// 读穿（60s TTL，内部聚合复用，不缓存 HTTP 响应、不给访问授权）。命中返回缓存，否则回源查询并回填。
const STATUS_AGG_CACHE_TTL = CACHE_TTL.statsKv;
const statusAggKey = (env: Env) => `status:aggregation:v1:${env.ENVIRONMENT || "production"}`;

/** 全表 COUNT/SUM 聚合的快照形状；字段为 undefined 表示原始查询失败（沿用逐项降级）。 */
interface StatusAggregation {
  clicks?: Record<string, number | string> | null;
  conv?: Record<string, number | string> | null;
  rollup?: Record<string, number | string> | null;
  entities?: Record<string, number | string> | null;
  lastError?: string | null;
}

async function scalar<T>(db: D1Database, sql: string): Promise<T | null> {
  try {
    return await db.prepare(sql).first<T>();
  } catch {
    return null;
  }
}

async function readClicksRolled(env: Env): Promise<Record<string, number | string> | null> {
  const cached = await readKvJson<{ clicks?: number | string; uniques?: number | string }>(
    env.DOMAIN_CONFIG_CACHE,
    CLICKS_ROLLED_CACHE_KEY,
  );
  if (cached && (cached.clicks !== undefined || cached.uniques !== undefined)) {
    return cached as Record<string, number | string>;
  }
  const row = await scalar<Record<string, number | string>>(
    env.DB,
    `SELECT COALESCE(SUM(clicks), 0) AS clicks,
            COALESCE(SUM(uniques), 0) AS uniques
       FROM click_stats_hourly`,
  );
  if (row) {
    await writeKvJson(env.DOMAIN_CONFIG_CACHE, CLICKS_ROLLED_CACHE_KEY, row, CACHE_TTL.statsKv);
  }
  return row;
}

/** 加载全表 COUNT/SUM 聚合快照：先读 Cache API（60s TTL），miss 才执行 D1 聚合并回填。
 *  无 Cache API（离线单测）或缓存读写失败 → 直接回源计算，绝不让缓存挡住路由。 */
async function loadStatusAggregation(env: Env): Promise<StatusAggregation> {
  const cache = edgeCache();
  const key = statusAggKey(env);
  if (cache) {
    try {
      const hit = await cache.get<StatusAggregation>(key, "json");
      if (hit) return hit;
    } catch {
      /* cache read 失败当作 miss，回源计算。 */
    }
  }
  const agg: StatusAggregation = {
    clicks: await readClicksRolled(env),
    conv: await scalar<Record<string, number | string>>(
      env.DB,
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
              SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
              MAX(created_at) AS latest
         FROM conversions`,
    ),
    rollup: await scalar<Record<string, number | string>>(
      env.DB,
      `SELECT COUNT(*) AS runs,
              SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END) AS ok_runs,
              MAX(hour_utc) AS last_hour,
              MAX(updated_at) AS last_update
         FROM rollup_runs`,
    ),
    entities: await scalar<Record<string, number | string>>(
      env.DB,
      `SELECT
         (SELECT COUNT(*) FROM campaigns WHERE archived_at IS NULL) AS campaigns,
         (SELECT COUNT(*) FROM offers    WHERE archived_at IS NULL) AS offers,
         (SELECT COUNT(*) FROM flows     WHERE archived_at IS NULL) AS flows,
         (SELECT COUNT(*) FROM landings  WHERE archived_at IS NULL) AS landings,
         (SELECT COUNT(*) FROM sources   WHERE archived_at IS NULL) AS sources,
         (SELECT COUNT(*) FROM networks  WHERE archived_at IS NULL) AS networks,
         (SELECT COUNT(*) FROM domains   WHERE archived_at IS NULL) AS domains`,
    ),
    lastError:
      (
        await scalar<{ error: string | null }>(
          env.DB,
          "SELECT error FROM rollup_runs WHERE ok = 0 ORDER BY hour_utc DESC LIMIT 1",
        )
      )?.error ?? null,
  };
  if (cache) {
    try {
      await cache.put(key, JSON.stringify(agg), { expirationTtl: STATUS_AGG_CACHE_TTL });
    } catch {
      /* 缓存写失败不阻断响应。 */
    }
  }
  return agg;
}

systemStatus.get("/", async (c) => {
  const env = c.env;
  const nowISO = new Date().toISOString();

  const [meta, agg] = await Promise.all([
    scalar<{ value: string }>(env.DB, "SELECT value FROM app_meta WHERE key = 'schema_version'"),
    loadStatusAggregation(env),
  ]);
  const { clicks, conv, rollup, entities, lastError } = agg;

  // AE 是远程查询，失败只降级该组件，不影响整个 Status。
  let aeClicks24h: number | null = null;
  let aeOk = false;
  try {
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const res = await env.ANALYTICS_SQL.query<{ clicks: number }>({
      query: `SELECT COUNT() AS clicks
                FROM ${clickAeTable(clickAeDataset(env.ENVIRONMENT))}
               WHERE timestamp >= $since
                 AND ${BLOCKED_INDEX_EXCLUSION}`,
      params: { since },
    });
    aeClicks24h = Number(res?.data?.[0]?.clicks) || 0;
    aeOk = true;
  } catch {
    aeOk = false;
  }

  let kvOk = false;
  try {
    await env.DOMAIN_CONFIG_CACHE.get("__status_probe__");
    kvOk = true;
  } catch {
    kvOk = false;
  }

  const n = (v: unknown) => Number(v) || 0;
  return c.json({
    ok: true,
    runtime: {
      environment: env.ENVIRONMENT || "unknown",
      version: "0.1.0",
      now: nowISO,
      schema: meta?.value ?? "unknown",
    },
    counters: {
      clicksRolled: n(clicks?.clicks),
      uniquesRolled: n(clicks?.uniques),
      conversions: n(conv?.total),
      approved: n(conv?.approved),
      rejected: n(conv?.rejected),
      latestConversionAt: conv?.latest ?? null,
      rollupRuns: n(rollup?.runs),
      rollupOkRuns: n(rollup?.ok_runs),
      lastRollupHour: rollup?.last_hour ?? null,
      lastRollupUpdate: rollup?.last_update ?? null,
      lastRollupError: lastError ?? null,
      aeClicks24h,
    },
    entities: {
      campaigns: n(entities?.campaigns),
      offers: n(entities?.offers),
      flows: n(entities?.flows),
      landings: n(entities?.landings),
      sources: n(entities?.sources),
      networks: n(entities?.networks),
      domains: n(entities?.domains),
    },
    components: [
      { name: "Worker runtime", detail: "Cloudflare Workers", status: "OK" },
      { name: "D1", detail: "keitaro-benchmark-db", status: environmentOK(clicks) ? "OK" : "ERROR" },
      { name: "KV", detail: "offer / landing / stats caches", status: kvOk ? "OK" : "ERROR" },
      {
        name: "Analytics Engine",
        detail: clickAeDataset(env.ENVIRONMENT),
        status: aeOk ? `OK · ${n(aeClicks24h)} clicks / 24h` : "UNREACHABLE",
      },
      { name: "Durable Objects", detail: "UniqueShard", status: "BOUND" },
      { name: "Cron", detail: "7 * * * * (hourly rollup)", status: rollup ? "OK" : "UNKNOWN" },
    ],
    cacheTelemetry: getCacheTelemetrySnapshot(),
  });
});

function environmentOK(row: unknown): boolean {
  return row != null;
}
