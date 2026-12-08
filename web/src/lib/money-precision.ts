// money-precision.ts —— 金额展示的「精度契约」（纯函数，无副作用，可属性测试）。
//
// 背景（2026-12-08 生产实测，90 天 9345 条点击）：
//   - 正成本 4862 条中 4604 条（94.7%）在 2 位小数下渲染成 $0.00；
//   - 成本量级主导区间是 1e-4 ~ 1e-2（4390 条），即 CPV/CPC 量级；
//   - 6 位小数下归零条数为 0；
//   - D1 转化最小正 revenue/payout = 0.000192，57 条正收入里 4 条在 2 位下渲染成 $0.00。
//
// 结论：单一全局小数位旋钮在结构上无法同时满足「成本（需 4–6 位）」与「收入/佣金（2 位）」，
// 且 toFixed 是定点截断——非零极小值会**被渲染成 0**，这是信息丢失而非格式问题。
//
// 契约两条：
//   1. 按指标定基础位数（cost/cpc/epc 用 4 位，收入/佣金/利润用 2 位）；
//   2. 非零保底：任何非零值都不得被渲染成 0——位数自动抬升到「不再为 0」为止，
//      抬到上限仍为 0 时改用科学计数法，绝不谎报 0。
//
// 全局 moneyDecimals（Settings → Main）保留为**未纳入契约的指标**的兜底，不再作为成本/收入的主控。

/** 纳入精度契约的金额指标；default = 未纳入契约，回退到全局 moneyDecimals。 */
export type MoneyMetric = "cost" | "cpc" | "epc" | "revenue" | "payout" | "profit" | "cpa" | "roi" | "default";

/**
 * 各指标的基础小数位。依据生产实测量级分布定标：
 * cost/cpc/epc 的主导量级在 1e-4 ~ 1e-2，4 位起步；收入/佣金/利润按常规货币习惯用 2 位。
 */
export const MONEY_BASE_DIGITS: Record<MoneyMetric, number> = {
  cost: 4,
  cpc: 4,
  epc: 4,
  revenue: 2,
  payout: 2,
  profit: 2,
  cpa: 2,
  roi: 2,
  default: 2,
};

/** 非零保底的位数上限；超过此上限仍会归零时改用科学计数法。 */
export const MONEY_MAX_DIGITS = 8;

/**
 * 非零保底位数：把 base 抬升到「该值不再被 toFixed 渲染成 0」为止。
 * 0 / 非有限值 → 原样返回 base（0 显示成 0.00 是正确的，不抬位）。
 */
export function nonZeroDigits(value: number, base: number, max: number = MONEY_MAX_DIGITS): number {
  const digits = Math.max(0, Math.min(max, Math.trunc(Number.isFinite(base) ? base : 0)));
  if (!Number.isFinite(value) || value === 0) return digits;
  const abs = Math.abs(value);
  let d = digits;
  while (d < max && Number(abs.toFixed(d)) === 0) d += 1;
  return d;
}

/** 抬到 max 位仍会归零（如 1e-12）→ 调用方应改用科学计数法而不是显示 0。 */
export function roundsToZero(value: number, digits: number): boolean {
  if (!Number.isFinite(value) || value === 0) return false;
  return Number(Math.abs(value).toFixed(digits)) === 0;
}

/** 按指标取最终小数位：契约内指标用契约基础位，契约外回退全局设置；两者都套非零保底。 */
export function moneyDigits(value: number, metric: MoneyMetric, fallbackDigits: number): number {
  const base = Object.hasOwn(MONEY_BASE_DIGITS, metric) ? MONEY_BASE_DIGITS[metric] : fallbackDigits;
  return nonZeroDigits(value, base);
}
