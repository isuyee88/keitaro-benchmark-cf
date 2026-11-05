import { fmtInt, fmtMoney, fmtPct } from "../lib/report";
import { useDisplayCurrency } from "../lib/display-currency";
import type { Summary } from "../lib/stats";

export interface KpiDef {
  key: string;
  label: string;
  color: string;
  value: (s: Summary) => string;
}

/** 参考 Dashboard 的 7 个纯色 KPI 块（顺序/颜色/标签与基线一致）。 */
export const DASHBOARD_KPIS: KpiDef[] = [
  { key: "clicks", label: "Clicks", color: "#417DDC", value: (s) => fmtInt(s.clicks) },
  { key: "uniques", label: "UC (campaign)", color: "#8B53E5", value: (s) => fmtInt(s.uniques) },
  { key: "conversions", label: "Conv.", color: "#E24B71", value: (s) => fmtInt(s.conversions) },
  { key: "cost", label: "Cost", color: "#E5BE00", value: (s) => fmtMoney(s.cost, 4) },
  { key: "revenue", label: "Revenue (confirmed)", color: "#DE6100", value: (s) => fmtMoney(s.revenue) },
  {
    key: "profit",
    label: "Profit/Loss (confirmed)",
    color: "#0EB0A8",
    value: (s) => fmtMoney(s.profit),
  },
  { key: "roi", label: "ROI (confirmed)", color: "#22A4D4", value: (s) => fmtPct(s.roi) },
];

export default function KpiCards({
  summary,
  hidden = [],
}: {
  summary?: Summary;
  hidden?: string[];
}) {
  useDisplayCurrency();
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
    <div className="flex gap-2" data-testid="dashboard-kpis">
      {DASHBOARD_KPIS.filter((k) => !hidden.includes(k.key)).map((k) => (
        <article
          key={k.key}
          data-testid={`kpi-${k.key}`}
          className="flex h-[52px] min-w-0 flex-1 flex-col items-center justify-center rounded-md px-1 text-[var(--tc-text-invert)]"
          style={{ backgroundColor: k.color }}
        >
          <span className="truncate text-[14px] leading-[18px]">{k.label}</span>
          <span className="mt-1 truncate text-[18px] font-medium leading-[18px] tabular-nums">{k.value(s)}</span>
        </article>
      ))}
    </div>
  );
}
