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

/** #676：指标单元格色调类。正 profit/roi 用 tc-prof（绿字+喷涂底+左缘，区别于普通 tc-pos 绿字），
 *   负 profit/roi 用 tc-neg；revenue 沿用 tc-pos/tc-neg；zero/null 无色调（保持中性）。 */
export function metricTone(metric: MetricKey | undefined, value: number | null | undefined): string {
  const v = value == null ? null : Number.isFinite(value) ? value : null;
  if (v == null || v === 0) return "";
  if (metric === "profit" || metric === "roi") return v > 0 ? "tc-prof" : "tc-neg";
  if (metric === "revenue") return v > 0 ? "tc-pos" : "tc-neg";
  return "";
}

/** Sum counts and amounts; recompute ratios from their summed operands. */
export function totalsText(metric: MetricKey, all: ReportRow[]): string | null {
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
