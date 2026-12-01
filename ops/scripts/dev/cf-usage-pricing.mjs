// cf-usage-pricing.mjs — official Cloudflare Workers Paid unit prices and a pure cost model.
// Sources (developers.cloudflare.com, retrieved 2026-11-30):
//   Workers pricing (requests, CPU ms, Workers Logs), Durable Objects pricing (requests, SQLite rows),
//   KV pricing, D1 pricing, Workers Analytics Engine pricing.
// Update this table only together with a citation; every cost claim in evidence files derives from it.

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
