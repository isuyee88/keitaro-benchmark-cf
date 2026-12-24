// routes/system-status.ts —— M6.4 Maintenance → Status 弹层的数据源。
// 只读；把 Cloudflare 栈映射成参考 Status 的「运行时 + 计数 + 组件」结构。
// 诚实边界：Workers 不暴露磁盘/CPU/内存/uptime，因此不伪造这些字段。
import { Hono } from "hono";

import type { Env } from "../types";
import { queryAll, queryOne } from "../infra/db";
import { BLOCKED_INDEX_EXCLUSION, clickAeDataset, clickAeTable } from "../lib/ae-dataset";
import { readEntityCountsSnapshot, type EntityCountsSnapshot } from "../lib/admin-counts-snapshot";
import { classifyCampaignClickTier } from "../lib/click-state-tier";
import { statsCacheTtlSeconds } from "../lib/env-tuning";
import {
  CACHE_TTL,
  edgeCache,
  getCacheTelemetrySnapshot,
  probeKv,
  readKvJson,
  readThroughEdgeJson,
  writeKvJson,
} from "../infra/cache";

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
  entities?: EntityCountsSnapshot | null;
  lastError?: string | null;
}

async function scalar<T>(db: D1Database, sql: string): Promise<T | null> {
  try {
    return await queryOne<T>(db, sql);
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
    await writeKvJson(env.DOMAIN_CONFIG_CACHE, CLICKS_ROLLED_CACHE_KEY, row, statsCacheTtlSeconds(env));
  }
  return row;
}

/** 加载全表 COUNT/SUM 聚合快照：先读 Cache API（60s TTL），miss 才执行 D1 聚合并回填。
 *  无 Cache API（离线单测）或缓存读写失败 → 直接回源计算，绝不让缓存挡住路由。 */
async function loadStatusAggregation(env: Env): Promise<StatusAggregation> {
  return readThroughEdgeJson(edgeCache(), statusAggKey(env), STATUS_AGG_CACHE_TTL, async () => {
    // #974(S1) 管理端 P95：5 路 D1 读取并行（各自一次往返），串行总和→并行最大值。
    const [clicks, conv, rollup, entities, lastErrorRow] = await Promise.all([
      readClicksRolled(env),
      scalar<Record<string, number | string>>(
        env.DB,
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
                SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
                MAX(created_at) AS latest
           FROM conversions`,
      ),
      scalar<Record<string, number | string>>(
        env.DB,
        `SELECT COUNT(*) AS runs,
                SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END) AS ok_runs,
                MAX(hour_utc) AS last_hour,
                MAX(updated_at) AS last_update
           FROM rollup_runs`,
      ),
      readEntityCountsSnapshot(env.DB),
      scalar<{ error: string | null }>(
        env.DB,
        "SELECT error FROM rollup_runs WHERE ok = 0 ORDER BY hour_utc DESC LIMIT 1",
      ),
    ]);
    return {
      clicks,
      conv,
      rollup,
      entities,
      lastError: lastErrorRow?.error ?? null,
    };
  });
}

/** AE 是远程查询：失败只降级该组件，不影响整个 Status。 */
async function checkAeClicks(env: Env): Promise<{ ok: boolean; clicks: number | null }> {
  try {
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const res = await env.ANALYTICS_SQL.query<{ clicks: number }>({
      query: `SELECT COUNT() AS clicks
                FROM ${clickAeTable(clickAeDataset(env.ENVIRONMENT))}
               WHERE timestamp >= $since
                 AND ${BLOCKED_INDEX_EXCLUSION}`,
      params: { since },
    });
    return { ok: true, clicks: Number(res?.data?.[0]?.clicks) || 0 };
  } catch {
    return { ok: false, clicks: null };
  }
}

function buildCounters(
  agg: StatusAggregation,
  aeClicks24h: number | null,
  n: (v: unknown) => number,
): Record<string, unknown> {
  return {
    clicksRolled: n(agg.clicks?.clicks),
    uniquesRolled: n(agg.clicks?.uniques),
    conversions: n(agg.conv?.total),
    approved: n(agg.conv?.approved),
    rejected: n(agg.conv?.rejected),
    latestConversionAt: agg.conv?.latest ?? null,
    rollupRuns: n(agg.rollup?.runs),
    rollupOkRuns: n(agg.rollup?.ok_runs),
    lastRollupHour: agg.rollup?.last_hour ?? null,
    lastRollupUpdate: agg.rollup?.last_update ?? null,
    lastRollupError: agg.lastError ?? null,
    aeClicks24h,
  };
}

function buildEntities(
  entities: EntityCountsSnapshot | null | undefined,
  nowISO: string,
  n: (v: unknown) => number,
): Record<string, unknown> {
  return {
    campaigns: n(entities?.campaigns),
    offers: n(entities?.offers),
    flows: n(entities?.flows),
    landings: n(entities?.landings),
    sources: n(entities?.sources),
    networks: n(entities?.networks),
    domains: n(entities?.domains),
    asOf: entities?.asOf ?? nowISO,
  };
}

function buildStatusComponents(
  env: Env,
  agg: StatusAggregation,
  kvOk: boolean,
  aeOk: boolean,
  aeClicks24h: number | null,
  n: (v: unknown) => number,
): Array<{ name: string; detail: string; status: string }> {
  return [
    { name: "Worker runtime", detail: "Cloudflare Workers", status: "OK" },
    { name: "D1", detail: "keitaro-benchmark-db", status: agg.clicks ? "OK" : "ERROR" },
    { name: "KV", detail: "offer / landing / stats caches", status: kvOk ? "OK" : "ERROR" },
    {
      name: "Analytics Engine",
      detail: clickAeDataset(env.ENVIRONMENT),
      status: aeOk ? `OK · ${n(aeClicks24h)} clicks / 24h` : "UNREACHABLE",
    },
    { name: "Durable Objects", detail: "UniqueShard", status: "BOUND" },
    { name: "Cron", detail: "5 * * * * (hourly rollup)", status: agg.rollup ? "OK" : "UNKNOWN" },
  ];
}

function runtimeVersionOf(env: Env): string {
  const tag = env.CF_VERSION_METADATA?.tag?.trim();
  if (tag) return tag;
  const id = env.CF_VERSION_METADATA?.id?.trim();
  if (id) return id;
  return "0.1.0";
}

systemStatus.get("/", async (c) => {
  const env = c.env;
  const nowISO = new Date().toISOString();

  const [meta, agg, ae, kvOk] = await Promise.all([
    scalar<{ value: string }>(env.DB, "SELECT value FROM app_meta WHERE key = 'schema_version'"),
    loadStatusAggregation(env),
    checkAeClicks(env),
    probeKv(env.DOMAIN_CONFIG_CACHE),
  ]);
  const aeClicks24h = ae.clicks;
  const aeOk = ae.ok;

  const n = (v: unknown) => Number(v) || 0;
  return c.json({
    ok: true,
    runtime: {
      environment: env.ENVIRONMENT || "unknown",
      version: runtimeVersionOf(env),
      now: nowISO,
      schema: meta?.value ?? "unknown",
    },
    counters: buildCounters(agg, aeClicks24h, n),
    entities: buildEntities(agg.entities, nowISO, n),
    components: buildStatusComponents(env, agg, kvOk, aeOk, aeClicks24h, n),
    cacheTelemetry: getCacheTelemetrySnapshot(),
  });
});

/** #1035 成本/性能驾驶舱端点：每 Campaign 点击状态档位（edge/tracked/exact）、缓存命中率快照与 Rollup 新鲜度。 */
systemStatus.get("/cockpit", async (c) => {
  c.header("Cache-Control", "no-store");
  const [campaigns, flows, latestRollup] = await Promise.all([
    queryAll<{
      id: number | string;
      name: string;
      state: string;
      bind_visitors: string | null;
      state_policy?: string | null;
    }>(
      c.env.DB,
      "SELECT id, name, state, bind_visitors, state_policy FROM campaigns WHERE archived_at IS NULL ORDER BY id DESC LIMIT 200",
    ),
    queryAll<{ campaign_id: string | null; state: string; filters: string | null; action_type?: string | null }>(
      c.env.DB,
      "SELECT campaign_id, state, filters, action_type FROM flows WHERE archived_at IS NULL AND state = 'active' LIMIT 1000",
    ),
    queryOne<{ hour_utc: string; updated_at: string }>(
      c.env.DB,
      "SELECT hour_utc, updated_at FROM rollup_runs WHERE ok = 1 ORDER BY hour_utc DESC LIMIT 1",
    ),
  ]);

  const flowsByCampaign = new Map<
    string,
    Array<{ state: string; filters: string | null; actionType?: string | null }>
  >();
  for (const f of flows) {
    if (!f.campaign_id) continue;
    const list = flowsByCampaign.get(f.campaign_id) ?? [];
    list.push({ state: f.state, filters: f.filters, actionType: f.action_type });
    flowsByCampaign.set(f.campaign_id, list);
  }

  const tiers = campaigns.map((camp) => {
    const id = String(camp.id);
    const bind =
      camp.bind_visitors === "s" || camp.bind_visitors === "sl" || camp.bind_visitors === "slo"
        ? camp.bind_visitors
        : null;
    const statePolicy =
      camp.state_policy === "auto" ||
      camp.state_policy === "edge" ||
      camp.state_policy === "tracked" ||
      camp.state_policy === "exact"
        ? camp.state_policy
        : null;
    const classified = classifyCampaignClickTier(
      { bindVisitors: bind, statePolicy },
      (flowsByCampaign.get(id) ?? []) as Parameters<typeof classifyCampaignClickTier>[1],
    );
    return {
      campaignId: id,
      name: camp.name,
      state: camp.state,
      statePolicy: statePolicy ?? "auto",
      ...classified,
    };
  });

  const tierCounts = { edge: 0, tracked: 0, exact: 0 };
  for (const t of tiers) tierCounts[t.tier] += 1;

  return c.json({
    ok: true,
    generatedAt: new Date().toISOString(),
    tierSummary: tierCounts,
    campaigns: tiers,
    cacheTelemetry: getCacheTelemetrySnapshot(),
    rollupWatermark: latestRollup?.hour_utc ?? null,
    rollupUpdatedAt: latestRollup?.updated_at ?? null,
  });
});
