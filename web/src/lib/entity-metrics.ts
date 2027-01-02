import type { MetricKey } from "./entity-ui";
import { fmtInt, fmtMetricMoney, fmtPct, type ReportRow } from "./report";
import { gradeCwvMetric, isCwvMetricKey, rumGradeClass } from "./rum-grade";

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
      return fmtInt(stats[metric] ?? 0);
    case "bots":
    case "streamUniques":
    case "globalUniques":
    case "lpViews":
    case "lpClicks":
      return stats[metric] == null ? "—" : fmtInt(stats[metric]);
    case "cost":
    case "revenue":
    case "payout":
    case "profit":
    case "epc":
    case "cpc":
      return stats[metric] == null ? "—" : fmtMetricMoney(stats[metric], metric);
    case "revenueSale":
    case "revenueLead":
    case "revenueRejected":
    case "revenueTrash":
      return stats[metric] == null ? "—" : fmtMetricMoney(stats[metric], "revenue");
    case "cr":
    case "roi":
      return fmtPct(stats[metric]);
    case "botShare":
      // Bot share = bots / clicks（同 AE blob10=is_bot 口径）。
      return stats.clicks > 0 ? fmtPct((stats.bots ?? 0) / stats.clicks) : "0%";
    case "lpCtr":
      // lpCtr 已是 100 * clicks/views 的百分比值（与 progression-report 同口径），直接带 % 展示。
      return stats.lpCtr == null ? "—" : `${fmtInt(stats.lpCtr)}%`;
    case "avgScrollPct":
    case "scrollOffer1Rate":
    case "interactiveRate":
      return stats[metric] == null ? "—" : fmtPct(stats[metric]);
    case "avgDwellMs":
      if (stats.avgDwellMs == null) return "—";
      return stats.avgDwellMs >= 1000 ? `${(stats.avgDwellMs / 1000).toFixed(1)}s` : `${fmtInt(stats.avgDwellMs)}ms`;
    case "ttbAvg":
      return stats.ttbAvg == null ? "—" : fmtInt(stats.ttbAvg);
    case "ttfbP75":
    case "lcpP75":
    case "inpP75":
    case "fcpP75":
    case "rumSamples":
      return stats[metric] == null ? "—" : fmtInt(stats[metric]);
    case "clsP75":
      return stats.clsP75 == null ? "—" : stats.clsP75.toFixed(3);
  }
}

/** #676：指标单元格色调类。正 profit/roi 用 tc-prof（绿字+喷涂底+左缘，区别于普通 tc-pos 绿字），
 *   负 profit/roi 用 tc-neg；revenue 沿用 tc-pos/tc-neg；CWV 指标按 P75 阈值分级；zero/null 无色调。 */
export function metricTone(metric: MetricKey | undefined, value: number | null | undefined): string {
  const v = value == null ? null : Number.isFinite(value) ? value : null;
  if (v == null) return "";
  if (isCwvMetricKey(metric)) {
    const grade = gradeCwvMetric(metric, v);
    return grade === "unknown" ? "" : rumGradeClass(grade);
  }
  if (v === 0) return "";
  if (metric === "profit" || metric === "roi") return v > 0 ? "tc-prof" : "tc-neg";
  if (metric === "revenue") return v > 0 ? "tc-pos" : "tc-neg";
  return "";
}

/** Sum counts and amounts; recompute ratios from their summed operands. */
export function totalsText(metric: MetricKey, all: ReportRow[]): string | null {
  // 仅对数值字段求和（ReportRow 中非数值键只有 name；botShare 为派生比例不在此列）。
  type NumericRowKey = Exclude<keyof ReportRow, "name">;
  const sum = (key: NumericRowKey) => all.reduce((total, row) => total + (row[key] ?? 0), 0);
  switch (metric) {
    case "clicks":
    case "uniques":
    case "streamUniques":
    case "globalUniques":
    case "bots":
    case "conversions":
    case "sales":
    case "leads":
    case "rejected":
    case "offers":
      return fmtInt(sum(metric));
    case "lpViews":
    case "lpClicks":
      // 仅当该列确实带数据（至少一行含该字段）才显示合计；progression 未接入时合计留空。
      return all.some((row) => row[metric] != null) ? fmtInt(sum(metric)) : null;
    case "cost":
      return fmtMetricMoney(sum("cost"), "cost");
    case "revenue":
    case "revenueSale":
    case "revenueLead":
    case "revenueRejected":
    case "revenueTrash":
      return fmtMetricMoney(sum(metric), "revenue");
    case "payout":
    case "profit":
      return fmtMetricMoney(sum(metric), metric);
    case "cr":
      return sum("clicks") > 0 ? fmtPct(sum("conversions") / sum("clicks")) : "—";
    case "roi":
      return sum("cost") > 0 ? fmtPct(sum("profit") / sum("cost")) : "—";
    case "botShare": {
      const bClicks = sum("clicks");
      return bClicks > 0 ? fmtPct(sum("bots") / bClicks) : "—";
    }
    case "epc":
      return sum("clicks") > 0 ? fmtMetricMoney(sum("revenue") / sum("clicks"), "epc") : "—";
    case "cpc":
      return sum("clicks") > 0 ? fmtMetricMoney(sum("cost") / sum("clicks"), "cpc") : "—";
    case "lpCtr":
      return all.some((row) => row.lpViews != null) && sum("lpViews") > 0
        ? `${fmtInt((100 * sum("lpClicks")) / sum("lpViews"))}%`
        : null;
    case "ttbAvg":
    case "ttfbP75":
    case "lcpP75":
    case "clsP75":
    case "inpP75":
    case "fcpP75":
    case "avgDwellMs":
    case "avgScrollPct":
    case "scrollOffer1Rate":
    case "interactiveRate":
      return null; // 均值/分位指标不可求和；总行省略。
    case "rumSamples":
      return all.some((row) => row.rumSamples != null) ? fmtInt(sum("rumSamples")) : null;
  }
}
