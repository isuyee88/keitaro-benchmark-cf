import { fmtInt, fmtMetricMoney, fmtPct } from "../lib/report";
import { useTranslation } from "react-i18next";
import { deltaText } from "../lib/comparison";
import { useDisplayCurrency } from "../lib/display-currency";
import { CHART_SERIES, useChartTheme } from "../lib/chart-palette";
import type { Delta } from "../lib/comparison";
import type { Summary } from "../lib/stats";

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

function KpiMixedNote({ currencies }: { currencies: string[] }) {
  const { t } = useTranslation();
  return (
    <p className="mt-1 text-[13px] leading-[1.45] text-[var(--tc-text-muted)]" data-testid="kpi-currency-mixed">
      {t("dashboard.currencyMixedDetail", {
        currencies: currencies.join(" / "),
        defaultValue: `Mixed currencies: ${currencies.join(" / ")} (not converted; amounts are added in their original currencies; see summary.currencyBreakdown for per-currency totals)`,
      })}
    </p>
  );
}

export default function KpiCards({
  summary,
  hidden = [],
  deltas = [],
}: {
  summary?: Summary;
  hidden?: string[];
  /** #51 对比区间差值（与 DASHBOARD_KPIS 同 key 对齐）；空 = 不显示差值行。 */
  deltas?: Delta[];
}) {
  const { t } = useTranslation();
  useDisplayCurrency();
  const theme = useChartTheme();
  const palette = CHART_SERIES[theme];
  const mixedCurrencies = summary?.currencies && summary.currencies.length > 1 ? summary.currencies : null;
  // #718 V-02：卡片本体改为语义令牌背景（--tc-surface），不再按主题色/逐 tile 前景色匹配；
  // 顶部 3px 色条仍用 palette 标识系列（见下方 92 行），KPI_FOREGROUND（#549/A02）不再消费。
  const s: Summary =
    summary ??
    ({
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
    } satisfies Summary);

  return (
    <div data-testid="dashboard-kpis-wrap">
      <div className="flex flex-wrap gap-2" data-testid="dashboard-kpis">
        {DASHBOARD_KPIS.map((k, i) => ({ k, i }))
          .filter(({ k }) => !hidden.includes(k.key))
          .map(({ k, i }) => {
            const d = deltas.find((x) => x.key === k.key);
            const text = d ? deltaText(d) : "";
            return (
              <article
                key={k.key}
                data-testid={`kpi-${k.key}`}
                className="relative flex min-h-[56px] min-w-[136px] flex-1 flex-col items-center justify-center overflow-hidden rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] px-2.5 py-1.5 text-[var(--tc-text)]"
                // #346：多币种混算时在金额卡片上给出原生 tooltip 说明口径。
                title={
                  mixedCurrencies
                    ? t("dashboard.currencyMixed", {
                        currencies: mixedCurrencies.join(" / "),
                        defaultValue: `Mixed currencies: ${mixedCurrencies.join(" / ")} (not converted; amounts are added in their original currencies)`,
                      })
                    : undefined
                }
              >
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 top-0 h-[3px]"
                  style={{ backgroundColor: palette[i] }}
                />
                <span className="text-center text-[13px] leading-[18px] text-[var(--tc-muted)]">
                  {t(`kpi.${k.key}`, { defaultValue: k.label })}
                </span>
                <span className="mt-0.5 text-center text-[18px] font-semibold leading-[20px] tabular-nums text-[var(--tc-text)]">
                  {k.value(s)}
                </span>
                {text && (
                  <span
                    className="mt-0.5 text-center text-[13px] leading-[1.4] tabular-nums text-[var(--tc-muted)]"
                    data-testid={`kpi-delta-${k.key}`}
                  >
                    {text}
                  </span>
                )}
              </article>
            );
          })}
      </div>
      {/* #346 币种携带：不做静默换汇（汇率源待用户决策），窗口内 DISTINCT currency>1
          时合计为混算值，必须显式提示，不得让用户误以为单一货币。 */}
      {mixedCurrencies && <KpiMixedNote currencies={mixedCurrencies} />}
    </div>
  );
}
