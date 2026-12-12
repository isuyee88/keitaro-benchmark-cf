// rum-summary.ts —— #1195 D9 F3 RUM 消费面：只读聚合 RUM_AE 为每 metric 的摘要（分位 + 达标率）。
//
// 本文件按 rum.ts 定义的字段读取 RUM_AE，把原始行聚合为管理端可读的 CWV 概览。
//
// 纪律：
//   - **只读**：仅 SELECT，绝不在管理端新增任何写路径/写端点。
//   - AE SQL 不支持 QUANTILE：分位在本地对原始行做 nearest-rank（参考 click-latency-report.mjs）。
//   - 只聚合 value（double2），不落任何敏感字段（不读取 token/query/完整 URL）。
//   - 查询失败/超时/绑定缺失一律降级返回 null，绝不把 AE 故障变成管理端 5xx 依赖。
import type { Env } from "../types";
import { RUM_AE_FIELDS, RUM_ANON_PATH, RUM_INDEX, RUM_METRIC_NAMES, type RumMetricName } from "./rum";

/** 单条内存 AGG 源行（由 AE SQL 投影而来；metric/value 为必要字段，path 可选）。 */
export interface RumRow {
  metric: string;
  value: number;
  path?: string;
}

export interface RumMetricSummary {
  metric: RumMetricName;
  n: number;
  /** 均值（毫秒/CLS 无量纲），四舍五入到 3 位小数。 */
  mean: number | null;
  p75: number | null;
  p90: number | null;
  p95: number | null;
  /** CWV 达标样本数：LCP ≤ 2500ms / INP ≤ 200ms / CLS ≤ 0.1。FCP/TTFB 为 null。 */
  good: number | null;
  /** good/n；无阈值或 n=0 时 null。 */
  goodRatio: number | null;
}

/** 按 path 分组的前若干条（限单 metric，默认 LCP，语义清晰可审计）。 */
export interface RumPathStat {
  path: string;
  n: number;
  p75: number | null;
  p90: number | null;
  p95: number | null;
  good: number | null;
  goodRatio: number | null;
}

export interface RumSummary {
  /** 查询窗口（毫秒）。 */
  windowMs: number;
  dataset: string;
  /** fetchedRows 达到 fetch 上限 → 分位基于最近子集（近似，非全量）。 */
  sampled: boolean;
  fetchedRows: number;
  metrics: RumMetricSummary[];
  /** 按路径分组的 top 若干条（非敏感；匿名路径恒为 `__anon` 哨兵）。 */
  topPaths: RumPathStat[];
}

// 仅为三项 Core Web Vitals（#1148）计算达标率。
const GOOD_THRESHOLD: Partial<Record<RumMetricName, number>> = { LCP: 2500, INP: 200, CLS: 0.1 };

/** 默认窗口小时数；可被 env RUM_SUMMARY_WINDOW_HOURS 覆盖（见 defaultWindowHours）。 */
export const RUM_SUMMARY_DEFAULT_HOURS = 24;
/** env RUM_SUMMARY_WINDOW_HOURS 合法区间 [1, 720]（30 天）；非法/缺失回落默认。 */
export const RUM_SUMMARY_MIN_HOURS = 1;
export const RUM_SUMMARY_MAX_HOURS = 720;

/** 解析 env RUM_SUMMARY_WINDOW_HOURS：非法/缺失回落默认 24h。 */
export function defaultWindowHours(raw: string | undefined, fallback = RUM_SUMMARY_DEFAULT_HOURS): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < RUM_SUMMARY_MIN_HOURS || n > RUM_SUMMARY_MAX_HOURS) return fallback;
  return Math.round(n);
}

/** nearest-rank 分位：s 必须已升序；空数组返回 null；q∈[0,1]。 */
export function nearestRankQuantile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

/** 把 AE 原始行折叠成每 metric 的摘要（含分位与达标率）。只认已登记的 metric 名，非法行静默跳过。 */
export function summarizeRumMetrics(rows: readonly RumRow[]): RumMetricSummary[] {
  const groups = new Map<RumMetricName, number[]>();
  for (const r of rows) {
    if (typeof r?.value !== "number" || !Number.isFinite(r.value) || r.value < 0) continue;
    if (!(RUM_METRIC_NAMES as readonly string[]).includes(r.metric)) continue;
    const list = groups.get(r.metric as RumMetricName) ?? [];
    list.push(r.value);
    groups.set(r.metric as RumMetricName, list);
  }
  const out: RumMetricSummary[] = [];
  for (const metric of RUM_METRIC_NAMES) {
    const values = groups.get(metric);
    if (!values || values.length === 0) continue;
    const sorted = [...values].sort((a, b) => a - b);
    const sum = values.reduce((s, x) => s + x, 0);
    const threshold = GOOD_THRESHOLD[metric];
    const good = threshold === undefined ? null : values.filter((v) => v <= threshold).length;
    out.push({
      metric,
      n: values.length,
      mean: Number((sum / values.length).toFixed(3)),
      p75: nearestRankQuantile(sorted, 0.75),
      p90: nearestRankQuantile(sorted, 0.9),
      p95: nearestRankQuantile(sorted, 0.95),
      good,
      goodRatio: good === null ? null : Number((good / values.length).toFixed(4)),
    });
  }
  return out;
}

/**
 * 按 path 分组的前若干条（限单 metric，默认 LCP——CWV 头条指标）。
 * 匿名上报在 AE 中保存空路径，摘要归到 `__anon`。
 */
export function summarizeRumPaths(rows: readonly RumRow[], metric: RumMetricName = "LCP", top = 8): RumPathStat[] {
  const groups = new Map<string, number[]>();
  for (const r of rows) {
    if (r.metric !== metric) continue;
    if (typeof r?.value !== "number" || !Number.isFinite(r.value) || r.value < 0) continue;
    const path = typeof r.path === "string" && r.path ? r.path : RUM_ANON_PATH;
    const list = groups.get(path) ?? [];
    list.push(r.value);
    groups.set(path, list);
  }
  const threshold = GOOD_THRESHOLD[metric];
  const stats: RumPathStat[] = [];
  for (const [path, values] of groups) {
    const sorted = [...values].sort((a, b) => a - b);
    const good = threshold === undefined ? null : values.filter((v) => v <= threshold).length;
    stats.push({
      path,
      n: values.length,
      p75: nearestRankQuantile(sorted, 0.75),
      p90: nearestRankQuantile(sorted, 0.9),
      p95: nearestRankQuantile(sorted, 0.95),
      good,
      goodRatio: good === null ? null : Number((good / values.length).toFixed(4)),
    });
  }
  stats.sort((a, b) => b.n - a.n);
  return stats.slice(0, top);
}

const AE_QUERY_TIMEOUT_MS = 2500;
const RUM_FETCH_LIMIT = 5000;
const RUM_FETCH_LIMIT_MAX = 20000;

function rumDataset(env: Env): string {
  return env.ENVIRONMENT === "preview" ? "keitaro_rum_events_preview" : "keitaro_rum_events";
}

export interface RumSummaryQueryOpts {
  /** 查询窗口（小时）；缺省取 env RUM_SUMMARY_WINDOW_HOURS 或默认 24。 */
  windowHours?: number;
  /** 拉取原始行上限（默认 5000，近似分位）；越小越快。 */
  limit?: number;
  /** 测试注入的“当前时间”，默认 Date.now()。 */
  now?: number;
}

/** 解析窗口小时数：opts 显式值优先，否则用 env RUM_SUMMARY_WINDOW_HOURS；失败回落默认。 */
function resolveWindowHours(opts: RumSummaryQueryOpts, envHours: string | undefined): number {
  return defaultWindowHours(opts.windowHours !== undefined ? String(opts.windowHours) : envHours);
}

function clampFetchLimit(raw: number | undefined): number {
  return Math.min(Math.max(1, Math.round(raw ?? RUM_FETCH_LIMIT)), RUM_FETCH_LIMIT_MAX);
}

function buildRumSql(dataset: string, since: string, until: string, limit: number): string {
  const metric = `blob${RUM_AE_FIELDS.blobs.indexOf("metric") + 1}`;
  const path = `blob${RUM_AE_FIELDS.blobs.indexOf("path") + 1}`;
  const value = `double${RUM_AE_FIELDS.doubles.indexOf("value") + 1}`;
  const metricNames = RUM_METRIC_NAMES.map((name) => `'${name}'`).join(",");
  // AE SQL 要求 ORDER BY 的 timestamp 同时出现在投影中。
  return [
    `SELECT ${metric} AS metric, ${value} AS value, ${path} AS path, timestamp`,
    `FROM events.analyticsEngine."${dataset}"`,
    `WHERE index1 = '${RUM_INDEX}' AND ${metric} IN (${metricNames})`,
    "  AND timestamp >= $since AND timestamp < $until",
    `  AND ${value} >= 0`,
    "ORDER BY timestamp DESC",
    `LIMIT ${limit}`,
  ].join("\n");
}

function runRumQuery(env: Env, args: { sql: string; since: string; until: string }): Promise<unknown> {
  return Promise.race([
    env.ANALYTICS_SQL.query({ query: args.sql, params: { since: args.since, until: args.until } }),
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error("rum-summary query timeout")), AE_QUERY_TIMEOUT_MS);
    }),
  ]);
}

interface CoercedRows {
  rows: RumRow[];
  fetched: number;
}

function coerceRumRows(raw: unknown): CoercedRows {
  const rawRows = Array.isArray(raw) ? raw : ((raw as { data?: unknown[] } | undefined)?.data ?? []);
  const rows: RumRow[] = [];
  for (const rr of rawRows) {
    const rec = rr as Record<string, unknown> | undefined;
    const value = Number(rec?.value);
    if (!Number.isFinite(value)) continue;
    rows.push({ metric: String(rec?.metric ?? ""), value, path: typeof rec?.path === "string" ? rec.path : "" });
  }
  return { rows, fetched: rawRows.length };
}

/**
 * 查询并聚合 RUM_AE 为概览。只读；绑定缺失/查询失败/超时返回 null（调用方降级，不当作空数据）。
 */
export async function queryRumSummary(env: Env, opts: RumSummaryQueryOpts = {}): Promise<RumSummary | null> {
  if (typeof env.ANALYTICS_SQL?.query !== "function") return null;
  const now = opts.now ?? Date.now();
  const windowHours = resolveWindowHours(opts, env.RUM_SUMMARY_WINDOW_HOURS);
  const limit = clampFetchLimit(opts.limit);
  const dataset = rumDataset(env);
  const since = new Date(now - windowHours * 3600_000).toISOString();
  const until = new Date(now).toISOString();
  try {
    const raw = await runRumQuery(env, { sql: buildRumSql(dataset, since, until, limit), since, until });
    const { rows, fetched } = coerceRumRows(raw);
    return {
      windowMs: windowHours * 3600_000,
      dataset,
      sampled: fetched >= limit,
      fetchedRows: rows.length,
      metrics: summarizeRumMetrics(rows),
      topPaths: summarizeRumPaths(rows),
    };
  } catch {
    return null;
  }
}
