// cf-usage-pricing.mjs — official Cloudflare Workers Paid unit prices, a pure cost model,
// and fixed vs variable (固定/变动) cost attribution for FinOps (#1197 F2-P1).
// Sources (developers.cloudflare.com, retrieved 2026-11-30):
//   Workers pricing (requests, CPU ms, Workers Logs), Durable Objects pricing (requests, SQLite rows),
//   KV pricing, D1 pricing, Workers Analytics Engine pricing.
// Update this table only together with a citation; every cost claim in evidence files derives from it.
//
// 固定/变动拆分 (costBreakdown):
//   固定 (fixed)  = cron / alarm / 管理端 / 预热等常驻开销。
//   变动 (variable) = 点击路径 / 回传 / 报表查询等随流量线性增长的开销。
//   usage 基线是「按 metric 聚合」的平坦计数，不含按用途(Route/RPC)的逐项数据，
//   因此单个共享 metric（如 workerRequests）无法自动拆开 —— 归类依赖本文件下
//   CLASSIFICATION 映射表 + fixedRatio（每 metric 计入固定的比例）。
//   这些 fixedRatio 是分析师可调的估算值，不是实测事实(见 §5 证据纪律)，必须用
//   路由级遥测校准。改动点清单见 costBreakdown 上方注释。

export const PRICES = Object.freeze({
  workerRequests: Object.freeze({ usdPerMillion: 0.3, includedPerMonth: 10e6 }),
  workerCpuMs: Object.freeze({ usdPerMillion: 0.02, includedPerMonth: 30e6 }),
  doRequests: Object.freeze({ usdPerMillion: 0.15, includedPerMonth: 1e6 }),
  doRowsRead: Object.freeze({ usdPerMillion: 0.001, includedPerMonth: 25e9 }),
  doRowsWritten: Object.freeze({ usdPerMillion: 1, includedPerMonth: 50e6 }),
  kvReads: Object.freeze({ usdPerMillion: 0.5, includedPerMonth: 10e6 }),
  kvWrites: Object.freeze({ usdPerMillion: 5, includedPerMonth: 1e6 }),
  d1RowsRead: Object.freeze({ usdPerMillion: 0.001, includedPerMonth: 25e9 }),
  d1RowsWritten: Object.freeze({ usdPerMillion: 1, includedPerMonth: 50e6 }),
  logsEvents: Object.freeze({ usdPerMillion: 0.6, includedPerMonth: 20e6 }),
  aeWrites: Object.freeze({ usdPerMillion: 0.25, includedPerMonth: 10e6 }),
});

const cents = (usd) => Math.round(usd * 100) / 100;

/**
 * @param {{ days: number, clicks: number, [metric: string]: number | null }} usage
 * monthlyUsd: billable cost for the window after prorated inclusions (null when the metric is missing).
 * perMillionClicksUsd: marginal (inclusion-free) cost per million clicks, comparable across traffic levels.
 */
export function unitCosts(usage, prices = PRICES) {
  const days = Number.isFinite(usage?.days) && usage.days > 0 ? usage.days : 30;
  const monthlyUsd = {};
  const missing = [];
  let marginal = 0;
  for (const [metric, price] of Object.entries(prices)) {
    const value = usage?.[metric];
    if (value === null || value === undefined || !Number.isFinite(value)) {
      monthlyUsd[metric] = null;
      missing.push(metric);
      continue;
    }
    const included = price.includedPerMonth * (days / 30);
    monthlyUsd[metric] = cents((Math.max(0, value - included) / 1e6) * price.usdPerMillion);
    marginal += (value / 1e6) * price.usdPerMillion;
  }
  const clicks = usage?.clicks;
  const perMillionClicksUsd = Number.isFinite(clicks) && clicks > 0 ? marginal / (clicks / 1e6) : null;
  return { monthlyUsd, perMillionClicksUsd, missing };
}

/**
 * 固定/变动映射表 (CLASSIFICATION)。
 * bucket: "fixed"（全固定）| "variable"（全变动）| "mixed"（共享，按 fixedRatio 拆分）| "unclassified"。
 * fixedRatio: 该 metric 的**计费成本**中计入「固定」的比例（0..1），余下计入「变动」。
 *   默认值是保守估算，偏低估固定占比（宁可把疑问算进变动）；拿不准就标 mixed 且保持低占比。
 *
 * 改动点清单（要让拆分从估算变成实测，需在下列位置补按用途遥测）：
 *   1. cf-usage-baseline.mjs 的 GraphQL/GraphQLGroups 按 route 维度(scriptRoute)分组，
 *      把 /c(点击)、/api/postback(回传)、/api/report(报表) 记为变动，
 *      把 cron handler、alarm handler、/api/admin/*(管理端)、预热/预热缓存 记为固定。
 *   2. workerRequests/workerCpuMs 无法拆开时，用 `request.url`/`request.headers` 的
 *      route 前缀(如 /api/admin、cron 的 User-Agent=Cron-Trigger)打标签后归并。
 *   3. D3/AE 已在跑的路由指标(if 有 connectivity_metrics)可直接查询，替代下方固定比例。
 *   4. 调优 fixedRatio：对照真实的 cron/alarm/admin 请求量占总请求的份额来更新。
 */
export const CLASSIFICATION = Object.freeze({
  workerRequests: Object.freeze({
    bucket: "mixed",
    fixedRatio: 0.1,
    note: "点击/postback/报表为主; cron/alarm/管理端小占比",
  }),
  workerCpuMs: Object.freeze({ bucket: "mixed", fixedRatio: 0.1, note: "同 workerRequests" }),
  doRequests: Object.freeze({ bucket: "variable", note: "UniqueShard/GlobalUniqueShard/ClickContextShard 去重路径" }),
  doRowsRead: Object.freeze({ bucket: "variable", note: "去重状态读取" }),
  doRowsWritten: Object.freeze({ bucket: "variable", note: "去重状态写入" }),
  kvReads: Object.freeze({ bucket: "mixed", fixedRatio: 0.05, note: "点击路径缓存读取为主; 预热/常驻小占比" }),
  kvWrites: Object.freeze({ bucket: "mixed", fixedRatio: 0.05, note: "同上" }),
  d1RowsRead: Object.freeze({
    bucket: "mixed",
    fixedRatio: 0.15,
    note: "postback 归因 + 报表查询为主; 管理端查询小占比",
  }),
  d1RowsWritten: Object.freeze({ bucket: "variable", note: "转化+归因+outbox 同批原子写" }),
  logsEvents: Object.freeze({ bucket: "mixed", fixedRatio: 0.3, note: "告警/日志常驻; 其余随请求" }),
  aeWrites: Object.freeze({ bucket: "variable", note: "每个点击/回传采样写入" }),
});

/**
 * 固定/变动成本拆分 + 按金额排序。
 * @param {{ days: number, clicks: number, [metric: string]: number | null }} usage
 * @param {typeof PRICES} prices
 * @param {typeof CLASSIFICATION} classification
 * @returns {{
 *   perMetric: Array<{ metric: string, monthlyUsd: number, bucket: string, fixedUsd: number, variableUsd: number }>,
 *   buckets: { fixed: number, variable: number, unclassified: number, fixedShare: number, variableShare: number },
 *   perMillionClicksUsd: number | null,
 *   missing: string[],
 * }}
 *   perMetric 已按 monthlyUsd（金额）降序，供「按金额/成本排而不是按行数」的 FinOps 决策。
 */
export function costBreakdown(usage, prices = PRICES, classification = CLASSIFICATION) {
  const { monthlyUsd, perMillionClicksUsd, missing } = unitCosts(usage, prices);
  const buckets = { fixed: 0, variable: 0, unclassified: 0 };
  const perMetric = [];
  for (const metric of Object.keys(prices)) {
    const usd = monthlyUsd[metric];
    if (usd === null) continue;
    const cls = classification[metric] ?? {};
    const bucket = cls.bucket ?? "unclassified";
    const ratio = Number.isFinite(cls.fixedRatio) ? cls.fixedRatio : 0;
    const fixedUsd = bucket === "fixed" ? usd : bucket === "mixed" ? cents(usd * ratio) : 0;
    const variableUsd = bucket === "variable" ? usd : bucket === "mixed" ? cents(usd * (1 - ratio)) : 0;
    buckets.fixed += fixedUsd;
    buckets.variable += variableUsd;
    if (bucket === "unclassified") buckets.unclassified += usd;
    perMetric.push({ metric, monthlyUsd: usd, bucket, fixedUsd, variableUsd });
  }
  perMetric.sort((a, b) => b.monthlyUsd - a.monthlyUsd); // 按金额/成本降序
  const fixed = cents(buckets.fixed);
  const variable = cents(buckets.variable);
  const classified = fixed + variable;
  return {
    perMetric,
    buckets: {
      fixed,
      variable,
      unclassified: cents(buckets.unclassified),
      fixedShare: classified > 0 ? Math.round((fixed / classified) * 100) : 0,
      variableShare: classified > 0 ? Math.round((variable / classified) * 100) : 0,
    },
    perMillionClicksUsd,
    missing,
  };
}
