import { edgeCache, observeEdgeCache, serverTimingRecorder } from "../lib/edge-cache";
import { reportCacheKey } from "../lib/report-cache-key";
// routes/stats.ts —— G7 汇总读端点（只读）：AE 点击 + D1 转化/收入。
// GET /api/stats/summary?since_iso=&until_iso=&campaign_id= → clicks/conversions/revenue over [since, until).
// 口径：点击/成本走 AE 采样加权（COUNT()/SUM(double1)/SUM(double2)）；转化/收入走 D1 conversions（只统计 approved）。
// F4：profit = revenue - cost；roi = profit / cost（cost=0 时为 0，不除零）。
import { Hono } from "hono";

import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { statsCacheTtlSeconds } from "../lib/env-tuning";
import { requireAdmin } from "../lib/auth";
import { sinceFromQuery } from "../lib/time";
import { SUMMARY_CONVERSIONS_SQL, conversionsSummarySql, queryReport, summaryClicksQuery } from "../lib/report";
import { queryConversionCurrencies, type ConversionCurrencyRow } from "../lib/report-metrics";
import type { MetricConversionType } from "../lib/report";
import { loadRuntimeSettings } from "../lib/runtime-settings";
import { clickAeDataset } from "../lib/ae-dataset";
import { safeQueryError } from "../lib/query-error";

export const stats = new Hono<{ Bindings: Env }>();
stats.use("*", requireAdmin);

interface ClickRow {
  clicks: number | string;
  uniques: number | string;
  cost?: number | string;
}

interface ConversionRow {
  total?: number;
  conversions?: number;
  rejected?: number;
  revenue?: number;
  payout?: number;
}

/** Normalize explicit ISO bounds so D1 text timestamps and AE share the same UTC interval. */
function parseSummaryBound(value: string): string | null {
  if (
    value.length > 64 ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      value,
    )
  )
    return null;
  const calendarDay = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  const ms = Date.parse(value);
  if (
    !Number.isFinite(ms) ||
    !Number.isFinite(calendarDay.getTime()) ||
    calendarDay.toISOString().slice(0, 10) !== value.slice(0, 10)
  )
    return null;
  return new Date(ms).toISOString();
}

stats.get("/summary", async (c) => {
  const dataset = clickAeDataset(c.env.ENVIRONMENT);
  const rawSince = c.req.query("since_iso");
  const since = rawSince === undefined ? sinceFromQuery(undefined) : parseSummaryBound(rawSince);
  if (!since) return c.json({ ok: false, error: "bad ?since_iso= (ISO-8601 required)" }, 400);
  const rawUntil = c.req.query("until_iso");
  const until = rawUntil === undefined ? undefined : parseSummaryBound(rawUntil);
  if (until === null) return c.json({ ok: false, error: "bad ?until_iso= (ISO-8601 required)" }, 400);
  if (until && Date.parse(until) <= Date.parse(since))
    return c.json({ ok: false, error: "?until_iso= must be after ?since_iso=" }, 400);
  const campaignId = c.req.query("campaign_id");
  if (
    campaignId !== undefined &&
    (!campaignId.trim() ||
      campaignId.length > 128 ||
      [...campaignId].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
  ) {
    return c.json({ ok: false, error: "bad ?campaign_id= (1..128 characters required)" }, 400);
  }
  const cacheKey = await reportCacheKey("summary", c.env.ENVIRONMENT, [since, until ?? null, campaignId ?? null]);
  const kv = observeEdgeCache(edgeCache(), serverTimingRecorder(c));

  // 内部 KV 汇总 TTL 60s；HTTP no-store，且鉴权先于本次缓存读取。
  if (kv) {
    try {
      const hit = await kv.get(cacheKey, "json");
      if (hit) {
        return c.json(hit);
      }
    } catch {
      /* 缓存读失败→回源，不阻汇总 */
    }
  }

  try {
    // #49 口径开关：conversion types 的 includeInConversions / includeInRevenue 接入汇总。
    // 设置读失败回落默认（全 true）→ SQL 与旧 approved 口径等价，不阻汇总。
    // DOMAIN_CONFIG_CACHE 缺失（纯单测环境）时用旧 SQL，indexes.test 的覆盖索引断言不受影响。
    let types: MetricConversionType[] | undefined;
    let summarySql = SUMMARY_CONVERSIONS_SQL;
    if (c.env.DOMAIN_CONFIG_CACHE) {
      types = (await loadRuntimeSettings(c.env)).conversionTypes;
      summarySql = conversionsSummarySql(types);
    }
    const filteredSummarySql = `${summarySql}${until ? "\n  AND created_at < ?" : ""}${campaignId ? "\n  AND campaign_id = ?" : ""}`;
    const bindings = [since, ...(until ? [until] : []), ...(campaignId ? [campaignId] : [])];
    const [clickRows, conv, currencyRows] = await Promise.all([
      queryReport<ClickRow>(c.env.ANALYTICS_SQL, summaryClicksQuery(since, until, campaignId, dataset)),
      queryOne<ConversionRow>(c.env.DB, filteredSummarySql, bindings),
      queryConversionCurrencies(c.env.DB, since, until, campaignId, types),
    ]);
    const click = clickRows[0];
    const clicks = Number(click?.clicks) || 0;
    const uniques = Number(click?.uniques) || 0;
    const cost = Number(click?.cost) || 0;
    const conversions = Number(conv?.conversions) || 0;
    const rejected = Number(conv?.rejected) || 0;
    const revenue = Number(conv?.revenue) || 0;
    const payout = Number(conv?.payout) || 0;
    const profit = revenue - cost;
    // #346 币种携带（A1 差异表 #23）：不做静默换汇（汇率源待用户决策），revenue 按原币存储。
    // 多币种窗口的合计是「混算」值——向 UI 透出去重币种列表与逐币种 breakdown，
    // 由前端在 DISTINCT currency>1 时提示「多币种混算」，不做任何换算。
    const currencies = currencyRows.map((row) => row.currency);
    const body = {
      ok: true,
      since,
      ...(until ? { until } : {}),
      ...(campaignId ? { campaignId } : {}),
      clicks,
      uniques,
      conversions,
      rejected,
      cost,
      revenue,
      payout,
      profit,
      roi: cost > 0 ? Math.round((profit / cost) * 10000) / 10000 : 0,
      conversionRate: clicks > 0 ? Math.round((conversions / clicks) * 10000) / 10000 : 0,
      currencies,
      // 逐币种核对口径；单币种窗口仍返回（通常只有 ["USD"]），不伪造缺失。
      currencyBreakdown: currencyRows as ConversionCurrencyRow[],
    };
    if (kv) {
      try {
        await kv.put(cacheKey, JSON.stringify(body), { expirationTtl: statsCacheTtlSeconds(c.env) });
      } catch {
        /* 缓存写失败不阻汇总返回 */
      }
    }
    return c.json(body);
  } catch {
    return c.json({ ok: false, ...safeQueryError(c) }, 502);
  }
});
