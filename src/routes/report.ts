// routes/report.ts —— M3.3 AE 报表读引擎 HTTP 路由（只读，外部/投流查询用）。
// GET /api/report?campaign=<campaignId>   → 单 campaign 按 offer 聚合
// GET /api/report/over      ?dim=campaignId|offerId|... → 全局某维度聚合
// 仅测试/运维入口；数值走 AE 采样加权口径（report.ts）。
import { Hono } from "hono";
import type { Env } from "../types";
import { CACHE_TTL, publicCache } from "../lib/cache";
import { isValidSince, sinceFromQuery, startOfReportDay } from "../lib/time";
import { dimensionRange } from "../lib/stats-range";
import { campaignReportQuery, dimensionReportQuery, dimensionRangeQuery, timeSeriesReportQuery, queryReport, mapRows, type ReportRow, type Dim, type Bucket, DIMS, BUCKETS } from "../lib/report";

export const report = new Hono<{ Bindings: Env }>();

const MAX_CAMPAIGN_ID = 128;

// M3.5：把一次聚合结果缓存进 ae-stats-cache。键含 dim+bucket+since（不同时间窗/桶各自缓存）。
// 读密集、容忍陈旧款（90-PLAN §4.1 红线：不缓存点击 302/postback/鉴权——聚合缓存不在其列）。
function statsCacheKey(dim: string, since: string, bucket?: string): string {
  return `stats:dim:${dim}:${bucket ?? "raw"}:${since}`;
}

// 分层缓存 L3：KV 命中直接回（容忍陈旧 ≤ttl），miss 回源后回填；KV 故障不阻报表。
async function cachedRows<T>(
  kv: KVNamespace | undefined,
  key: string,
  ttl: number,
  compute: () => Promise<T[]>
): Promise<T[]> {
  if (kv) {
    try {
      const hit = await kv.get(key, "json");
      if (hit) return hit as T[];
    } catch {
      /* 缓存读失败→回源，不阻报表 */
    }
  }
  const rows = await compute();
  if (kv) {
    try {
      await kv.put(key, JSON.stringify(rows), { expirationTtl: ttl });
    } catch {
      /* 缓存写失败不阻报表返回 */
    }
  }
  return rows;
}

async function cachedDimension(
  kv: KVNamespace | undefined,
  dim: string,
  since: string,
  compute: () => Promise<ReportRow[]>,
  bucket?: string
): Promise<ReportRow[]> {
  return cachedRows(kv, statsCacheKey(dim, since, bucket), CACHE_TTL.reportKv, compute);
}

report.get("/", async (c) => {
  const campaign = c.req.query("campaign");
  if (!campaign) return c.json({ ok: false, error: "need ?campaign=" }, 400);
  if (campaign.length > MAX_CAMPAIGN_ID) return c.json({ ok: false, error: `campaign too long (max ${MAX_CAMPAIGN_ID})` }, 400);
  const rawSince = c.req.query("since_iso");
  if (!isValidSince(rawSince)) return c.json({ ok: false, error: "bad ?since_iso= (ISO-8601 required)" }, 400);
  const since = sinceFromQuery(rawSince);
  try {
    // campaign 报表也走 KV：键独立命名空间，避免与 /over 维度缓存互撞。
    const rows = await cachedRows(
      c.env.AE_STATS_CACHE,
      `stats:campaign:${campaign}:${since}`,
      CACHE_TTL.reportKv,
      () => queryReport<ReportRow>(c.env.ANALYTICS_SQL, campaignReportQuery(campaign, since))
    );
    publicCache(c, CACHE_TTL.reportBrowser, CACHE_TTL.reportEdge);
    return c.json({ ok: true, campaign, since, rows: mapRows(rows) });
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "query failed" }, 502);
  }
});

report.get("/over", async (c) => {
  const bucketRaw = c.req.query("bucket");
  const bucket = bucketRaw as Bucket | undefined;
  if (bucketRaw && !BUCKETS.includes(bucket!)) {
    return c.json({ ok: false, error: `bad ?bucket=, one of ${BUCKETS.join(",")}` }, 400);
  }
  const rawSince = c.req.query("since_iso");
  if (!isValidSince(rawSince)) return c.json({ ok: false, error: "bad ?since_iso= (ISO-8601 required)" }, 400);
  const since = sinceFromQuery(rawSince);

  // G7b 时间序列模式：?bucket=hour|day，返回全局时间桶序列（dim 不参与分组，可省略）。
  if (bucket) {
    try {
      const rows = await cachedDimension(
        c.env.AE_STATS_CACHE,
        "__timeseries__",
        since,
        () => queryReport<ReportRow>(c.env.ANALYTICS_SQL, timeSeriesReportQuery(since, bucket)),
        bucket
      );
      publicCache(c, CACHE_TTL.reportBrowser, CACHE_TTL.reportEdge);
      return c.json({ ok: true, bucket, since, rows: mapRows(rows) });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || "query failed" }, 502);
    }
  }
  const dim = c.req.query("dim") as Dim | undefined;
  if (!dim || !DIMS.includes(dim)) return c.json({ ok: false, error: `need ?dim= one of ${DIMS.join(",")}` }, 400);
  // 可选 until_iso：给「同一窗口 AE vs D1」对账用（只查 AE，不切换数据源）。
  const rawUntil = c.req.query("until_iso");
  if (!isValidSince(rawUntil)) return c.json({ ok: false, error: "bad ?until_iso= (ISO-8601 required)" }, 400);
  if (rawUntil) {
    if (Date.parse(rawUntil) <= Date.parse(since)) {
      return c.json({ ok: false, error: "until_iso must be after since_iso" }, 400);
    }
    try {
      const rows = await cachedRows(
        c.env.AE_STATS_CACHE,
        `stats:dim:${dim}:range:${since}:${rawUntil}`,
        CACHE_TTL.reportKv,
        () => queryReport<ReportRow>(c.env.ANALYTICS_SQL, dimensionRangeQuery(dim, since, rawUntil))
      );
      publicCache(c, CACHE_TTL.reportBrowser, CACHE_TTL.reportEdge);
      return c.json({ ok: true, dim, since, until: rawUntil, rows: mapRows(rows) });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || "query failed" }, 502);
    }
  }
  // 报表维度聚合：ae-stats-cache 缓存（命中回陈旧，miss 合并刷新一次）。ANALYTICS_SQL 或 KV 异常→502。
  try {
    const rows = await cachedDimension(c.env.AE_STATS_CACHE, dim, since, () =>
      queryReport<ReportRow>(c.env.ANALYTICS_SQL, dimensionReportQuery(dim, since))
    );
    publicCache(c, CACHE_TTL.reportBrowser, CACHE_TTL.reportEdge);
    return c.json({ ok: true, dim, since, rows: mapRows(rows) });
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "query failed" }, 502);
  }
});

/** until 按 5 分钟向下取整：与 since 同粒度，避免「当前时刻」让 KV 缓存每请求都 miss。 */
const UNTIL_BUCKET_MS = 5 * 60_000;
function bucketUntil(ms: number): number {
  return Math.floor(ms / UNTIL_BUCKET_MS) * UNTIL_BUCKET_MS;
}

// M5 分层范围报表：历史读 D1（可 >90 天），今天读 AE（5 分钟 KV 缓存），跨天合并。
// GET /api/report/range?dim=&since_iso=&until_iso=
report.get("/range", async (c) => {
  const dim = c.req.query("dim") as Dim | undefined;
  if (!dim || !DIMS.includes(dim)) return c.json({ ok: false, error: `need ?dim= one of ${DIMS.join(",")}` }, 400);
  const rawSince = c.req.query("since_iso");
  if (!isValidSince(rawSince)) return c.json({ ok: false, error: "bad ?since_iso= (ISO-8601 required)" }, 400);
  const rawUntil = c.req.query("until_iso");
  if (!isValidSince(rawUntil)) return c.json({ ok: false, error: "bad ?until_iso= (ISO-8601 required)" }, 400);

  const now = Date.now();
  const since = sinceFromQuery(rawSince);
  const until = rawUntil ? new Date(Math.min(Date.parse(rawUntil), now)).toISOString() : new Date(bucketUntil(now)).toISOString();
  if (Date.parse(until) <= Date.parse(since)) {
    return c.json({ ok: false, error: "until_iso must be after since_iso" }, 400);
  }

  const historical = Date.parse(until) <= Date.parse(startOfReportDay(now));
  const ttl = historical ? CACHE_TTL.rangeHistoricalKv : CACHE_TTL.rangeKv;
  const cacheKey = `stats:range:${dim}:${since}:${until}`;
  const kv = c.env.AE_STATS_CACHE;

  if (kv) {
    try {
      const hit = await kv.get(cacheKey, "json");
      if (hit) {
        publicCache(c, CACHE_TTL.reportBrowser, CACHE_TTL.reportEdge);
        return c.json(hit);
      }
    } catch {
      /* 缓存读失败→回源 */
    }
  }

  try {
    const out = await dimensionRange(c.env, dim, since, until, now);
    const body = { ok: true, dim, since, until, ...out };
    if (kv) {
      try {
        await kv.put(cacheKey, JSON.stringify(body), { expirationTtl: ttl });
      } catch {
        /* 缓存写失败不阻返回 */
      }
    }
    publicCache(c, CACHE_TTL.reportBrowser, CACHE_TTL.reportEdge);
    return c.json(body);
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "query failed" }, 502);
  }
});