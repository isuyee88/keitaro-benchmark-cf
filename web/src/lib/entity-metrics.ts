import type { MetricKey } from "./entity-ui";
import { fmtInt, fmtMoney, fmtPct, type ReportRow } from "./report";

/** Shared by table cells and CSV so optional columns retain the same values. */
export function metricText(metric: MetricKey | undefined, stats: ReportRow | undefined): string {
  if (!stats) return "0";
  if (!metric) return "—";
  switch (metric) {
    case "clicks":
    case "uniques":
    case "conversions":
    case "sales":
    case "leads":
    case "rejected":
    case "offers":
      return fmtInt(stats[metric]);
    case "cost":
    case "revenue":
    case "payout":
    case "profit":
    case "epc":
    case "cpc":
      return fmtMoney(stats[metric]);
    case "cr":
    case "roi":
      return fmtPct(stats[metric]);
    case "ttbAvg":
      return stats.ttbAvg == null ? "—" : fmtInt(stats.ttbAvg);
  }
}

/** Sum counts and amounts; recompute ratios from their summed operands. */
export function totalsText(metric: MetricKey, all: ReportRow[]): string | null {
  if (all.length === 0) return null;
  const sum = (key: MetricKey) => all.reduce((total, row) => total + (row[key] ?? 0), 0);
  switch (metric) {
    case "clicks":
    case "uniques":
    case "conversions":
    case "sales":
    case "leads":
    case "rejected":
    case "offers":
      return fmtInt(sum(metric));
    case "cost":
    case "revenue":
    case "payout":
    case "profit":
      return fmtMoney(sum(metric));
    case "cr":
      return sum("clicks") > 0 ? fmtPct(sum("conversions") / sum("clicks")) : "—";
    case "roi":
      return sum("cost") > 0 ? fmtPct(sum("profit") / sum("cost")) : "—";
    case "epc":
      return sum("clicks") > 0 ? fmtMoney(sum("revenue") / sum("clicks")) : "—";
    case "cpc":
      return sum("clicks") > 0 ? fmtMoney(sum("cost") / sum("clicks")) : "—";
    case "ttbAvg":
      return null; // TTB 为平均值，对平均值求和无意义；总行省略。
  }
}
