// routes/report.ts —— M3.3 AE 报表读引擎 HTTP 路由（只读，外部/投流查询用）。
// GET /api/report?campaign=<campaignId>   → 单 campaign 按 offer 聚合
// GET /api/report/over      ?dim=campaignId|offerId|... → 全局某维度聚合
// 仅测试/运维入口；数值走 AE 采样加权口径（report.ts）。
import { Hono } from "hono";
import type { Env } from "../types";
import { campaignReportQuery, dimensionReportQuery, timeSeriesReportQuery, queryReport, mapRows, type ReportRow, type Dim, type Bucket, DIMS, BUCKETS } from "../lib/report";

export const report = new Hono<{ Bindings: Env }>();

function sinceFromQuery(q: string | undefined, defH = 24): string {
  // 默认近 24h；允许 ?since_iso= 显式覆盖（ISO 带 T/Z）。
  if (q) return q;
  return new Date(Date.now() - defH * 3600_000).toISOString();
}

// M3.5：把一次聚合结果缓存进 ae-stats-cache。键含 dim+bucket+since（不同时间窗/桶各自缓存）。
// 读密集、容忍陈旧款（90-PLAN §4.1 红线：不缓存点击 302/postback/鉴权——聚合缓存不在其列）。
function statsCacheKey(dim: string, since: string, bucket?: string): string {
  return `stats:dim:${dim}:${bucket ?? "raw"}:${since}`;
}
const STATS_TTL = 120; // 秒；报表聚合陈旧容忍 ≤120s

async function cachedDimension(
  kv: KVNamespace,
  dim: string,
  since: string,
  compute: () => Promise<ReportRow[]>,
  bucket?: string
): Promise<ReportRow[]> {
  const key = statsCacheKey(dim, since, bucket);
  // 1) 缓存命中 → 直接回（陈旧 ≤ TTL）
  try {
    const hit = await kv.get(key, "json");
    if (hit) return hit as ReportRow[];
  } catch {
    /* 缓存读失败→回源，不阻报表 */
  }
  // 2) miss → 实时查 AE（读合并刷新：同一 since 的重叠请求合并到一次回源）
  const rows = await compute();
  try {
    await kv.put(key, JSON.stringify(rows), { expirationTtl: STATS_TTL });
  } catch {
    /* 缓存写失败不阻报表返回 */
  }
  return rows;
}

report.get("/", async (c) => {
  const campaign = c.req.query("campaign");
  if (!campaign) return c.json({ ok: false, error: "need ?campaign=" }, 400);
  const since = sinceFromQuery(c.req.query("since_iso"));
  try {
    const rows = await queryReport<ReportRow>(c.env.ANALYTICS_SQL, campaignReportQuery(campaign, since));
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
  const since = sinceFromQuery(c.req.query("since_iso"));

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
      return c.json({ ok: true, bucket, since, rows: mapRows(rows) });
    } catch (e: any) {
      return c.json({ ok: false, error: e?.message || "query failed" }, 502);
    }
  }

  const dim = c.req.query("dim") as Dim | undefined;
  if (!dim || !DIMS.includes(dim)) return c.json({ ok: false, error: `need ?dim= one of ${DIMS.join(",")}` }, 400);
  // 报表维度聚合：ae-stats-cache 缓存（命中回陈旧，miss 合并刷新一次）。ANALYTICS_SQL 或 KV 异常→502。
  try {
    const rows = await cachedDimension(c.env.AE_STATS_CACHE, dim, since, () =>
      queryReport<ReportRow>(c.env.ANALYTICS_SQL, dimensionReportQuery(dim, since))
    );
    return c.json({ ok: true, dim, since, rows: mapRows(rows) });
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "query failed" }, 502);
  }
});