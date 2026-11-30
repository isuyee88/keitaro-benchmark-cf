import { fmtInt, fmtMoney, fmtPct } from "../lib/report";
import { deltaText } from "../lib/comparison";
import { useDisplayCurrency } from "../lib/display-currency";
import { CHART_SERIES, useChartTheme } from "../lib/chart-palette";
import { KPI_FOREGROUND } from "../lib/kpi-card-contrast";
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
  { key: "cost", label: "Cost", value: (s) => fmtMoney(s.cost, 4) },
  { key: "revenue", label: "Revenue (confirmed)", value: (s) => fmtMoney(s.revenue) },
  {
    key: "profit",
    label: "Profit/Loss (confirmed)",
    value: (s) => fmtMoney(s.profit),
  },
  { key: "roi", label: "ROI (confirmed)", value: (s) => fmtPct(s.roi) },
];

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
  useDisplayCurrency();
  const theme = useChartTheme();
  const palette = CHART_SERIES[theme];
  // A02（#549）：每 tile 前景按 (解析主题, 下标) 取自 KPI_FOREGROUND，替代固定白字；
  // label/value/delta 三行继承 article 前景（子元素无 color 覆写），单色覆盖三行文字。
  const foreground = KPI_FOREGROUND[theme];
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
      <div className="flex gap-2" data-testid="dashboard-kpis">
        {DASHBOARD_KPIS.map((k, i) => ({ k, i }))
          .filter(({ k }) => !hidden.includes(k.key))
          .map(({ k, i }) => {
            const d = deltas.find((x) => x.key === k.key);
            const text = d ? deltaText(d) : "";
            return (
              <article
                key={k.key}
                data-testid={`kpi-${k.key}`}
                className="flex h-[52px] min-w-0 flex-1 flex-col items-center justify-center rounded-md px-1"
                style={{ backgroundColor: palette[i], color: foreground[i] }}
                // #346：多币种混算时在金额卡片上给出原生 tooltip 说明口径。
                title={
                  s.currencies && s.currencies.length > 1
                    ? `多币种混算：${s.currencies.join(" / ")}（未换汇，金额按原币相加）`
                    : undefined
                }
              >
                <span className="truncate text-[14px] leading-[18px]">{k.label}</span>
                <span className="mt-1 truncate text-[18px] font-medium leading-[18px] tabular-nums">{k.value(s)}</span>
                {text && (
                  <span className="truncate text-[11px] leading-[13px] tabular-nums" data-testid={`kpi-delta-${k.key}`}>
                    {text}
                  </span>
                )}
              </article>
            );
          })}
      </div>
      {/* #346 币种携带：不做静默换汇（汇率源待用户决策），窗口内 DISTINCT currency>1
          时合计为混算值，必须显式提示，不得让用户误以为单一货币。 */}
      {s.currencies && s.currencies.length > 1 && (
        <p className="mt-1 text-[11px] text-[var(--tc-text-muted)]" data-testid="kpi-currency-mixed">
          多币种混算：{s.currencies.join(" / ")}（未换汇，金额按原币相加；逐币种口径见 summary.currencyBreakdown）
        </p>
      )}
    </div>
  );
}
