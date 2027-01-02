import { useTranslation } from "react-i18next";
import { CHART_SERIES, useChartTheme } from "../lib/chart-palette";
import { deltaText, type Delta } from "../lib/comparison";
import { useDisplayCurrency } from "../lib/display-currency";
import { fmtInt, fmtMetricMoney, fmtPct, type TimeSeriesPoint } from "../lib/report";
import type { Summary } from "../lib/stats";
import { KpiSparkline } from "./KpiSparkline";
import { KpiStatCard, type KpiTone, type MetricTrendPolarity } from "./ui-blocks/barrel";

export interface KpiDef {
  key: string;
  label: string;
  value: (s: Summary) => string;
}

/** 参考 Dashboard 的 7 个纯色 KPI 块（顺序/标签与基线一致）。颜色不再内联（#59）：
 * 按下标取 chart-palette 的当前主题系列色，light 档即 Keitaro 实测基线。 */
export const DASHBOARD_KPIS: KpiDef[] = [
  { key: "clicks", label: "Clicks", value: (s) => fmtInt(s.clicks) },
  { key: "uniques", label: "UC (campaign)", value: (s) => fmtInt(s.uniques) },
  { key: "conversions", label: "Conv.", value: (s) => fmtInt(s.conversions) },
  { key: "cost", label: "Cost", value: (s) => fmtMetricMoney(s.cost, "cost") },
  { key: "revenue", label: "Revenue (confirmed)", value: (s) => fmtMetricMoney(s.revenue, "revenue") },
  {
    key: "profit",
    label: "Profit/Loss (confirmed)",
    value: (s) => fmtMetricMoney(s.profit, "profit"),
  },
  { key: "roi", label: "ROI (confirmed)", value: (s) => fmtPct(s.roi) },
];

const KPI_POLARITY: Record<string, MetricTrendPolarity> = {
  clicks: "neutral",
  uniques: "neutral",
  conversions: "higher-better",
  cost: "neutral",
  revenue: "higher-better",
  profit: "higher-better",
  roi: "higher-better",
};

function kpiValueTone(key: string, s: Summary): KpiTone | undefined {
  if (key !== "profit" && key !== "roi") return undefined;
  const raw = key === "profit" ? s.profit : s.roi;
  if (!Number.isFinite(raw) || raw === 0) return undefined;
  return raw > 0 ? "positive" : "negative";
}

function kpiDeltaTone(delta: Delta | undefined, polarity: MetricTrendPolarity): KpiTone {
  if (!delta || delta.dir === "flat" || polarity === "neutral") return "neutral";
  const isUp = delta.dir === "up";
  if (polarity === "higher-better") return isUp ? "positive" : "negative";
  return isUp ? "negative" : "positive";
}

const EMPTY_SUMMARY: Summary = {
  since: "",
  clicks: 0,
  uniques: 0,
  conversions: 0,
  rejected: 0,
  cost: 0,
  revenue: 0,
  payout: 0,
  profit: 0,
  roi: 0,
  conversionRate: 0,
};

function KpiMixedNote({ currencies }: { currencies: string[] }) {
  const { t } = useTranslation();
  return (
    <p className="mt-1 text-xs text-[var(--tc-text-muted)]" data-testid="kpi-currency-mixed">
      {t("dashboard.currencyMixedDetail", {
        currencies: currencies.join(" / "),
        defaultValue: `Mixed currencies: ${currencies.join(" / ")} (not converted; amounts are added in their original currencies; see summary.currencyBreakdown for per-currency totals)`,
      })}
    </p>
  );
}

function extractSparklineValues(key: string, rows: readonly TimeSeriesPoint[] | undefined): number[] {
  if (!rows || rows.length < 2) return [];
  switch (key) {
    case "clicks":
      return rows.map((r) => r.clicks);
    case "uniques":
      return rows.map((r) => r.uniques);
    case "conversions":
      return rows.map((r) => r.conversions);
    case "cost":
      return rows.map((r) => r.cost);
    case "revenue":
      return rows.map((r) => r.revenue);
    case "profit":
      return rows.map((r) => r.profit);
    case "roi":
      return rows.map((r) => r.roi);
    default:
      return [];
  }
}

export default function KpiCards({
  summary,
  hidden = [],
  deltas = [],
  seriesRows,
}: {
  summary?: Summary;
  hidden?: string[];
  /** #51 对比区间差值（与 DASHBOARD_KPIS 同 key 对齐）；空 = 不显示差值行。 */
  deltas?: Delta[];
  /** #1956 PR-4 可选时间序列点，用于在 KPI 卡片底部渲染零依赖 SVG 趋势迷你图。 */
  seriesRows?: readonly TimeSeriesPoint[];
}) {
  const { t } = useTranslation();
  useDisplayCurrency();
  const theme = useChartTheme();
  const palette = CHART_SERIES[theme];
  const mixedCurrencies = summary?.currencies && summary.currencies.length > 1 ? summary.currencies : null;
  // #718 V-02：卡片本体改为语义令牌背景（--tc-surface），不再按主题色/逐 tile 前景色匹配；
  // 顶部 3px 色条仍用 palette 标识系列（见下方 KpiStatCard accentColor），KPI_FOREGROUND（#549/A02）不再消费。
  const mixedTitle = mixedCurrencies
    ? t("dashboard.currencyMixed", {
        currencies: mixedCurrencies.join(" / "),
        defaultValue: `Mixed currencies: ${mixedCurrencies.join(" / ")} (not converted; amounts are added in their original currencies)`,
      })
    : undefined;
  const s = summary ?? EMPTY_SUMMARY;
  const visibleKpis = DASHBOARD_KPIS.map((k, i) => ({ k, i })).filter(({ k }) => !hidden.includes(k.key));

  return (
    <div data-testid="dashboard-kpis-wrap">
      <div className="flex flex-wrap gap-2" data-testid="dashboard-kpis">
        {visibleKpis.map(({ k, i }) => {
          const d = deltas.find((x) => x.key === k.key);
          const text = d ? deltaText(d) : "";
          const polarity = KPI_POLARITY[k.key] ?? "neutral";
          const deltaTone = kpiDeltaTone(d, polarity);
          const sparkValues = extractSparklineValues(k.key, seriesRows);
          return (
            <KpiStatCard
              key={k.key}
              size="compact"
              testId={`kpi-${k.key}`}
              deltaTestId={`kpi-delta-${k.key}`}
              // #346：多币种混算时在金额卡片上给出原生 tooltip 说明口径。
              title={mixedTitle}
              accentColor={palette[i]}
              label={t(`kpi.${k.key}`, { defaultValue: k.label })}
              value={k.value(s)}
              valueTone={kpiValueTone(k.key, s)}
              polarity={polarity}
              deltaText={text || undefined}
              deltaTone={deltaTone}
            >
              {sparkValues.length >= 2 ? (
                <KpiSparkline values={sparkValues} color={palette[i]} testId={`kpi-sparkline-${k.key}`} />
              ) : null}
            </KpiStatCard>
          );
        })}
      </div>
      {/* #346 币种携带：不做静默换汇（汇率源待用户决策），窗口内 DISTINCT currency>1
          时合计为混算值，必须显式提示，不得让用户误以为单一货币。 */}
      {mixedCurrencies && <KpiMixedNote currencies={mixedCurrencies} />}
    </div>
  );
}
