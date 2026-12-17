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
const round2 = (value) => Math.round(value * 100) / 100;
const byMetricName = (a, b) => a.metric.localeCompare(b.metric);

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

/** 三档默认月点击量：1M / 10M / 100M（#1197 D11 F10）。 */
export const DEFAULT_TIERS = Object.freeze([1e6, 10e6, 100e6]);

/** 该 metric 的固定占比；混合桶取 CLASSIFICATION.fixedRatio，未分类按变动（0）处理。 */
function fixedRatioFor(metric, classification) {
  const cls = classification[metric];
  if (!cls) return 0;
  if (cls.bucket === "fixed") return 1;
  if (cls.bucket === "variable") return 0;
  const ratio = Number.isFinite(cls.fixedRatio) ? cls.fixedRatio : 0;
  return Math.min(1, Math.max(0, ratio));
}

/**
 * 1M / 10M / 100M 三档月度成本投影（#1197 D11 F10）。
 *
 * 口径（全部是估算，不是账单）：
 *   1. 把基线窗口用量按 days→30 折算成月用量，再按 CLASSIFICATION 的 fixedRatio 拆成
 *      「固定用量」与「变动用量」。fixedRatio 是分析师估算值，非路由级实测。
 *   2. 固定用量保持平铺（不随档位变化）；变动用量按「档位月点击 / 基线月点击」线性缩放。
 *   3. 每档按完整月 `includedPerMonth` 冲抵免费额度，不按天折算。约定先冲抵固定用量、
 *      余额冲抵变动用量（只影响固定/变动归因，不改变总金额），因此固定计费 USD 在各档恒定。
 *   4. 基线 clicks 缺失或为 0 时无法换算每点击变动量：全部用量按固定部分平铺，变动不投影。
 *   5. 缺失 metric（含 logsEvents）不伪造为 0，写入 `missing` 并从成本中剔除。
 *
 * @param {{ days: number, clicks: number, [metric: string]: number | null }} usage
 * @param {typeof PRICES} prices
 * @param {typeof CLASSIFICATION} classification
 * @param {{ tiers?: number[] }} [options] 自定义档位（任意月点击量；默认 1M/10M/100M）；升序去重。
 * @returns {{
 *   baseline: { days: number, monthlyScale: number, clicksPerMonth: number | null },
 *   tiers: Array<{ clicksPerMonth: number, fixedUsd: number, variableUsd: number, totalUsd: number,
 *     effectiveVariableUsdPerMillionClicks: number | null,
 *     perMetric: Array<{ metric: string, bucket: string, fixedRatio: number, fixedUnitsPerMonth: number,
 *       variableUnitsPerClick: number, usageAtTier: number, includedPerMonth: number, billableUnits: number,
 *       fixedUsd: number, variableUsd: number, totalUsd: number }>,
 *     exhaustedInclusions: Array<{ metric: string, includedPerMonth: number, usageAtTier: number, billableUnits: number, totalUsd: number }> }>,
 *   fixedUsdPerMonth: number,
 *   grossFixedUsdPerMonth: number,
 *   variableUsdPerMillionClicks: number | null,
 *   firstExhaustedInclusion: { metric: string, includedPerMonth: number, fixedUnitsPerMonth: number, variableUnitsPerClick: number, atClicksPerMonth: number } | null,
 *   inclusionBreakpoints: Array<{ metric: string, includedPerMonth: number, fixedUnitsPerMonth: number, variableUnitsPerClick: number, atClicksPerMonth: number, usageAtBreakpoint: number, billableUsdAtBreakpoint: number }>,
 *   missing: string[],
 *   unclassified: string[],
 *   assumptions: string[],
 * }}
 *   `firstExhaustedInclusion` = 免费额度最早被击穿的 metric（按 atClicksPerMonth 升序；固定用量本身
 *   已超额度记 0 点击）。`variableUsdPerMillionClicks` 是不含免费额度的边际变动成本/$1M。
 */
export function projectTiers(usage, prices = PRICES, classification = CLASSIFICATION, options = {}) {
  const days = Number.isFinite(usage?.days) && usage.days > 0 ? usage.days : 30;
  const monthlyScale = 30 / days;
  const clicksRaw = usage?.clicks;
  const clicksPerMonth = Number.isFinite(clicksRaw) && clicksRaw > 0 ? clicksRaw * monthlyScale : null;
  const requested = Array.isArray(options.tiers) ? options.tiers : DEFAULT_TIERS;
  const tierClicks = [...new Set(requested.filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  const tiers = tierClicks.length > 0 ? tierClicks : [...DEFAULT_TIERS];

  const missing = [];
  const unclassified = [];
  const monthly = new Map();
  for (const [metric, price] of Object.entries(prices)) {
    const value = usage?.[metric];
    if (value === null || value === undefined || !Number.isFinite(value)) {
      missing.push(metric);
      continue;
    }
    if (!classification[metric]) unclassified.push(metric);
    const ratio = fixedRatioFor(metric, classification);
    const monthlyUsage = value * monthlyScale;
    // 没有基线点击时，把观察到的用量全部按固定部分平铺，避免编造每点击变动率。
    const fixedUnits = clicksPerMonth === null ? monthlyUsage : monthlyUsage * ratio;
    const variableUnitsPerClick = clicksPerMonth === null ? 0 : (monthlyUsage * (1 - ratio)) / clicksPerMonth;
    monthly.set(metric, {
      price,
      bucket: classification[metric]?.bucket ?? "unclassified",
      ratio,
      fixedUnits,
      variableUnitsPerClick,
    });
  }

  let grossFixedRaw = 0;
  let fixedRaw = 0;
  let marginalVariablePerMillion = 0;
  for (const item of monthly.values()) {
    grossFixedRaw += (item.fixedUnits / 1e6) * item.price.usdPerMillion;
    fixedRaw += cents((Math.max(0, item.fixedUnits - item.price.includedPerMonth) / 1e6) * item.price.usdPerMillion);
    marginalVariablePerMillion += item.variableUnitsPerClick * item.price.usdPerMillion;
  }

  const inclusionBreakpoints = [];
  for (const [metric, item] of monthly) {
    const included = item.price.includedPerMonth;
    let atClicksPerMonth;
    if (item.fixedUnits > included) atClicksPerMonth = 0;
    else if (item.variableUnitsPerClick > 0)
      atClicksPerMonth = Math.floor((included - item.fixedUnits) / item.variableUnitsPerClick) + 1;
    else continue; // 固定与变动用量都不会超额度：该 metric 永不击穿
    const usageAtBreakpoint = item.fixedUnits + item.variableUnitsPerClick * atClicksPerMonth;
    inclusionBreakpoints.push({
      metric,
      includedPerMonth: included,
      fixedUnitsPerMonth: round2(item.fixedUnits),
      variableUnitsPerClick: round2(item.variableUnitsPerClick),
      atClicksPerMonth,
      usageAtBreakpoint: round2(usageAtBreakpoint),
      billableUsdAtBreakpoint: cents((Math.max(0, usageAtBreakpoint - included) / 1e6) * item.price.usdPerMillion),
    });
  }
  inclusionBreakpoints.sort(
    (a, b) =>
      a.atClicksPerMonth - b.atClicksPerMonth || b.usageAtBreakpoint - a.usageAtBreakpoint || byMetricName(a, b),
  );

  const projectedTiers = tiers.map((clicksPerMonthTier) => {
    let tierFixedRaw = 0;
    let tierVariableRaw = 0;
    const perMetric = [];
    const exhaustedInclusions = [];
    for (const [metric, item] of monthly) {
      const variableUnits = item.variableUnitsPerClick * clicksPerMonthTier;
      const usageAtTier = item.fixedUnits + variableUnits;
      const includedPerMonth = item.price.includedPerMonth;
      const billableUnits = Math.max(0, usageAtTier - includedPerMonth);
      const fixedBillableUnits = Math.max(0, item.fixedUnits - includedPerMonth);
      const variableBillableUnits = Math.max(0, billableUnits - fixedBillableUnits);
      // 先按分四舍五入再累加，保证「分项合计 = 档位合计」（与 costBreakdown 的记账方式一致）。
      const fixedUsd = cents((fixedBillableUnits / 1e6) * item.price.usdPerMillion);
      const variableUsd = cents((variableBillableUnits / 1e6) * item.price.usdPerMillion);
      tierFixedRaw += fixedUsd;
      tierVariableRaw += variableUsd;
      const row = {
        metric,
        bucket: item.bucket,
        fixedRatio: item.ratio,
        fixedUnitsPerMonth: round2(item.fixedUnits),
        variableUnitsPerClick: round2(item.variableUnitsPerClick),
        usageAtTier: round2(usageAtTier),
        includedPerMonth,
        billableUnits: round2(billableUnits),
        fixedUsd,
        variableUsd,
        totalUsd: cents(fixedUsd + variableUsd),
      };
      perMetric.push(row);
      if (billableUnits > 0) {
        exhaustedInclusions.push({
          metric,
          includedPerMonth,
          usageAtTier: row.usageAtTier,
          billableUnits: row.billableUnits,
          totalUsd: row.totalUsd,
        });
      }
    }
    perMetric.sort((a, b) => b.totalUsd - a.totalUsd || b.usageAtTier - a.usageAtTier || byMetricName(a, b));
    exhaustedInclusions.sort(
      (a, b) => b.totalUsd - a.totalUsd || b.billableUnits - a.billableUnits || byMetricName(a, b),
    );
    const fixedUsd = cents(tierFixedRaw);
    const variableUsd = cents(tierVariableRaw);
    return {
      clicksPerMonth: clicksPerMonthTier,
      fixedUsd,
      variableUsd,
      totalUsd: cents(fixedUsd + variableUsd),
      effectiveVariableUsdPerMillionClicks:
        clicksPerMonthTier > 0 ? round2(variableUsd / (clicksPerMonthTier / 1e6)) : null,
      perMetric,
      exhaustedInclusions,
    };
  });

  const firstBroken = inclusionBreakpoints[0] ?? null;
  const firstExhaustedInclusion = firstBroken
    ? {
        metric: firstBroken.metric,
        includedPerMonth: firstBroken.includedPerMonth,
        fixedUnitsPerMonth: firstBroken.fixedUnitsPerMonth,
        variableUnitsPerClick: firstBroken.variableUnitsPerClick,
        atClicksPerMonth: firstBroken.atClicksPerMonth,
      }
    : null;

  const assumptions = [
    "固定/变动拆分沿用 CLASSIFICATION.fixedRatio 估算值（非路由级实测）：fixedRatio 表示该 metric 计费用量中计入固定的比例，必须用按 route/RPC 的遥测校准。",
    "固定部分：基线窗口用量按 days→30 折算成月用量后乘以 fixedRatio，保持平铺不随档位变化；变动部分：按 (1 - fixedRatio) × 档位月点击 / 基线月点击 线性缩放。",
    "免费额度：每档按完整月的 includedPerMonth 冲抵，不按天折算；约定先冲抵固定部分、余额冲抵变动部分（只影响固定/变动归因，不影响总金额）。",
    "价格表为 Workers Paid 官方单价（developers.cloudflare.com，2026-11-30 检索）；不含税费、R2/D1 存储、其他账户服务与 Enterprise 折扣。",
    "基线为模拟流量时固定开销被放大；若某 metric 的固定开销被 CLASSIFICATION 归为变动（如 doRequests 的 alarm），其免费额度击穿点会偏早、变动/$1M 会偏高。",
  ];
  if (missing.length > 0) assumptions.push(`缺失指标未计入投影（不伪造为 0）：${missing.join("、")}。`);
  if (unclassified.length > 0) assumptions.push(`未分类指标按变动处理（fixedRatio=0）：${unclassified.join("、")}。`);
  if (clicksPerMonth === null) {
    assumptions.push("基线 clicks 缺失或为 0：无法按点击外推，全部用量按固定部分平铺（变动部分不投影）。");
  }

  return {
    baseline: {
      days,
      monthlyScale,
      clicksPerMonth: clicksPerMonth === null ? null : round2(clicksPerMonth),
    },
    tiers: projectedTiers,
    fixedUsdPerMonth: cents(fixedRaw),
    grossFixedUsdPerMonth: round2(grossFixedRaw),
    variableUsdPerMillionClicks: clicksPerMonth === null ? null : round2(marginalVariablePerMillion),
    firstExhaustedInclusion,
    inclusionBreakpoints,
    missing,
    unclassified,
    assumptions,
  };
}

/**
 * D11 F10 的任意倍率入口：把基线月点击 × multiplier 作为唯一档位，其余口径同 projectTiers。
 * 基线 clicks 缺失/为 0 或 multiplier 非法时退回默认三档（1M/10M/100M）。
 */
export function projectMonthly(usage, multiplier = 1, prices = PRICES, classification = CLASSIFICATION) {
  const days = Number.isFinite(usage?.days) && usage.days > 0 ? usage.days : 30;
  const clicks = usage?.clicks;
  const baselineMonthlyClicks = Number.isFinite(clicks) && clicks > 0 ? clicks * (30 / days) : null;
  const tiers =
    baselineMonthlyClicks !== null && Number.isFinite(multiplier) && multiplier > 0
      ? [baselineMonthlyClicks * multiplier]
      : [];
  return projectTiers(usage, prices, classification, { tiers });
}

/**
 * 预算护栏：把投影结果与月度预算阈值比较。默认只告警（非阻塞），由调用方决定是否升级为退出码。
 * @param {ReturnType<typeof projectTiers>} projection
 * @param {number | null | undefined} budgetUsd
 * @returns {{ configured: boolean, budgetUsd: number | null, exceeded: boolean,
 *   firstExceededTier: number | null, tiers: Array<{ clicksPerMonth: number, totalUsd: number, overByUsd: number }> }}
 */
export function budgetGuardrail(projection, budgetUsd) {
  if (!Number.isFinite(budgetUsd) || budgetUsd < 0) {
    return { configured: false, budgetUsd: null, exceeded: false, firstExceededTier: null, tiers: [] };
  }
  const tiers = (projection?.tiers ?? []).map((tier) => ({
    clicksPerMonth: tier.clicksPerMonth,
    totalUsd: tier.totalUsd,
    overByUsd: cents(Math.max(0, tier.totalUsd - budgetUsd)),
  }));
  const firstExceeded = tiers.find((tier) => tier.totalUsd > budgetUsd) ?? null;
  return {
    configured: true,
    budgetUsd,
    exceeded: firstExceeded !== null,
    firstExceededTier: firstExceeded ? firstExceeded.clicksPerMonth : null,
    tiers,
  };
}
