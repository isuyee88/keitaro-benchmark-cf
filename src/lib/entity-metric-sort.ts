import type { WorkbenchEntityName } from "./entities";

const metricColumns = {
  sales: "sales",
  leads: "leads",
  rejected: "rejected",
  cpc: "cpc",
  clicks: "clicks",
  uniques: "uniques",
  conversions: "conversions",
  cr: "cr",
  revenue: "revenue",
  reportPayout: "payout",
  cost: "cost",
  profit: "profit",
  roi: "roi",
  epc: "epc",
  offers: "offers",
  // #491 Sources 补充运营列（bots / UC stream·global / per-status revenue）排序。
  bots: "bots",
  streamUniques: "streamUniques",
  globalUniques: "globalUniques",
  revenueSale: "revenueSale",
  revenueLead: "revenueLead",
  revenueRejected: "revenueRejected",
  revenueTrash: "revenueTrash",
} as const;

type MetricSort = keyof typeof metricColumns;

export function workbenchMetricSort(name: WorkbenchEntityName, sort: string): MetricSort | undefined {
  if (sort === "offers" && name !== "networks") return undefined;
  return Object.hasOwn(metricColumns, sort) ? (sort as MetricSort) : undefined;
}

function numericMetric(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

export function sortWorkbenchIds(
  ids: string[],
  rows: object[],
  dimension: "sourceId" | "networkId",
  sort: MetricSort,
  order: "asc" | "desc",
): string[] {
  const values = new Map(
    rows.map((entry) => {
      const row = entry as Record<string, unknown>;
      return [String(row[dimension]), numericMetric(row[metricColumns[sort]])] as const;
    }),
  );
  const direction = order === "asc" ? 1 : -1;
  // Sources and Networks use positive INTEGER IDs. Length then digit order keeps even IDs above the safe JS range stable.
  return [...ids].sort((left, right) => {
    const leftValue = values.get(left) ?? 0;
    const rightValue = values.get(right) ?? 0;
    if (leftValue !== rightValue) return (leftValue < rightValue ? -1 : 1) * direction;
    return left.length - right.length || (left < right ? -1 : left > right ? 1 : 0);
  });
}
