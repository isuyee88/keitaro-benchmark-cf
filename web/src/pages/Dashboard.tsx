import { useEffect, useMemo, useState } from "react";
import DimensionValue from "../components/DimensionValue";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";

import DashboardChart from "../components/DashboardChart";
import DateRange, { rangeBounds, type DateRangeValue } from "../components/DateRange";
import KpiCards, { DASHBOARD_KPIS } from "../components/KpiCards";
import ReportGrid from "../components/ReportGrid";
import { Icon } from "../components/icons";
import { CLICK_COLUMNS, fetchClicks } from "../lib/clicks";
import { listAllEntities } from "../lib/entities";
import {
  RANGES,
  fetchDimensionReport,
  fetchTimeSeriesReport,
  fmtInt,
  fmtDateTime,
  rangeHours,
  type Bucket,
  type ReportRow,
  type TimeSeriesPoint,
  presetRange,
} from "../lib/report";
// #120：custom 区间 URL 序列化（YYYY-MM-DD，UTC+8 日界）。
import { customRangeFromQueryValues, customRangeToQueryValues, isoToDateTimeLocal } from "../lib/calendar";
import { fetchSummary } from "../lib/stats";
import { summaryDeltas } from "../lib/comparison";

const PANELS = [
  { dim: "campaignId", title: "Campaign" },
  { dim: "landingId", title: "Landing page" },
  { dim: "offerId", title: "Offer" },
  { dim: "sourceId", title: "Source" },
] as const;
const RECENT_CLICK_UUID = CLICK_COLUMNS.find((column) => column.key === "clickId")!;
const RECENT_CLICK_IP = CLICK_COLUMNS.find((column) => column.key === "ip")!;

function PanelTable({ title, rows }: { title: string; rows: ReportRow[] }) {
  return (
    <ReportGrid
      testId={`dashboard-${title.toLowerCase().replaceAll(" ", "-")}`}
      rows={rows.slice(0, 8)}
      getKey={(r) => r.name}
      columns={[
        { key: "name", label: title, render: (r) => <span className="block max-w-[240px] truncate">{r.name}</span> },
        { key: "clicks", label: "Clicks", align: "right", render: (r) => fmtInt(r.clicks) },
        { key: "uniques", label: "UC (campaign)", align: "right", render: (r) => fmtInt(r.uniques) },
        { key: "conv", label: "Conv.", align: "right", render: (r) => fmtInt(r.conversions) },
      ]}
    />
  );
}

function DashboardPanel({
  dim,
  title,
  since,
  until,
  campaignId,
}: {
  dim: (typeof PANELS)[number]["dim"];
  title: string;
  since: string;
  until?: string;
  campaignId: string;
}) {
  const q = useQuery({
    queryKey: ["dash", "panel", dim, since, until, campaignId],
    queryFn: () =>
      fetchDimensionReport(dim, since, { metrics: true, campaignId: campaignId || undefined, untilIso: until }),
    retry: false,
  });
  return (
    <section className="tc-panel" data-testid={`panel-${dim}`}>
      <PanelTable title={title} rows={q.data ?? []} />
    </section>
  );
}

export default function Dashboard() {
  const qc = useQueryClient();
  // #47：range 入 URL（读一次挂载初值，变更 replace 写回），刷新/分享可恢复。
  const [params, setParams] = useSearchParams();
  // #84：挂载初值快照不用 useRef 挂载读（refs 规则禁止渲染期访问 ref）——
  // Dashboard 是 index 路由单例，useState 惰性初始化只在首渲染执行一次，行为等价旧 ref。
  const [range, setRange] = useState<string>(() => {
    const r = params.get("range") ?? "24h";
    return RANGES.some((x) => x.key === r) ? r : "24h";
  });
  const [campaignId, setCampaignId] = useState("");
  const [hiddenKpis, setHiddenKpis] = useState<string[]>([]);
  // #53：range 值统一走 DateRangeValue（preset=8 预设任一；custom=手选起止）。
  // #120：custom 区间经 URL since/until 参数（YYYY-MM-DD，UTC+8 日界）持久化——
  // 读一次挂载初值，非法回退 24h（对齐 #47 非法值语义）。
  const [dateValue, setDateValue] = useState<DateRangeValue>(() => {
    const custom = customRangeFromQueryValues(params.get("since"), params.get("until"));
    if (custom) return { kind: "custom", range: custom };
    return { kind: "preset", key: presetRange(range) ?? "24h" };
  });
  const [dateOpen, setDateOpen] = useState(false);
  const { since, until } = useMemo(() => rangeBounds(dateValue), [dateValue]);
  const bucket: Bucket =
    dateValue.kind === "custom"
      ? Date.parse(until!) - Date.parse(since) <= 86400_000 * 3
        ? "hour"
        : "day"
      : range === "24h"
        ? "hour"
        : "day";

  // #51 对比区间：off=关；prev=前一时段（主区间同长）；custom=自定义倍数（对主区间）。
  // URL 参数 compare=off|prev|custom，刷新/分享可恢复（与 #47 range 入 URL 同模式）。
  // #84：挂载初值快照同 range（useState 惰性初始化，替代 useRef 挂载读）。
  const [compare, setCompare] = useState<string>(() => {
    const c = params.get("compare") ?? "off";
    return ["off", "prev", "custom"].includes(c) ? c : "off";
  });
  const [compareFactor, setCompareFactor] = useState(1);
  useEffect(() => {
    const next = new URLSearchParams();
    // #53/#120：preset 写 range=<key>；custom 写 since/until（YYYY-MM-DD）——互斥不并存。
    if (dateValue.kind === "custom") {
      const k = customRangeToQueryValues(dateValue.range);
      next.set("since", k.since);
      next.set("until", k.until);
    } else if (range !== "24h") next.set("range", range);
    if (compare !== "off") next.set("compare", compare);
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [dateValue, range, compare, params, setParams]);

  const compareSinceIso = useMemo(() => {
    if (compare === "off") return null;
    // 对比区间 = [since - window*factor, since)：同长窗口，终点即主区间起点。
    const factor = compare === "custom" ? Math.max(1, compareFactor) : 1;
    // review-gate P2：绝对窗（dayKey/custom，until 非空）窗口长必须取 until-since，
    // 否则 yesterday/this_month/last_month/custom 全部落 fallback 24h——对比窗口与主区间
    // 不等长，「前一时段同长」语义破坏（yesterday 恰 24h 对齐属巧合掩盖）。
    const windowMs = until ? Date.parse(until) - Date.parse(since) : rangeHours(range) * 3600_000;
    return new Date(Date.parse(since) - windowMs * factor).toISOString();
  }, [compare, since, until, range, compareFactor]);
  const compareSummaryQuery = useQuery({
    queryKey: ["dash", "summary", compareSinceIso, since, campaignId],
    queryFn: () => fetchSummary(compareSinceIso!, { untilIso: since, campaignId: campaignId || undefined }),
    retry: false,
    enabled: !!compareSinceIso,
  });
  const compareSeriesQuery = useQuery({
    queryKey: ["dash", "compare-series", bucket, compareSinceIso, since, campaignId],
    queryFn: () =>
      fetchTimeSeriesReport(bucket, compareSinceIso!, {
        metrics: true,
        campaignId: campaignId || undefined,
        untilIso: since,
      }),
    retry: false,
    enabled: !!compareSinceIso,
  });

  const campaignsQuery = useQuery({
    queryKey: ["dash", "campaigns"],
    queryFn: () => listAllEntities("campaigns"),
    retry: false,
  });

  const summaryQuery = useQuery({
    queryKey: ["dash", "summary", since, until, campaignId],
    queryFn: () => fetchSummary(since, { untilIso: until, campaignId: campaignId || undefined }),
    retry: false,
  });

  const deltas = useMemo(
    () => summaryDeltas(summaryQuery.data, compareSummaryQuery.data),
    [summaryQuery.data, compareSummaryQuery.data],
  );
  const comparePoints: TimeSeriesPoint[] = compareSeriesQuery.data ?? [];

  const seriesQuery = useQuery({
    queryKey: ["dash", "series", bucket, since, until, campaignId],
    queryFn: () =>
      fetchTimeSeriesReport(bucket, since, { metrics: true, campaignId: campaignId || undefined, untilIso: until }),
    retry: false,
  });

  const recentQuery = useQuery({
    queryKey: ["dash", "recent", since, until, campaignId],
    queryFn: () => fetchClicks({ sinceIso: since, untilIso: until, limit: 10, campaignId: campaignId || undefined }),
    retry: false,
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["dash"] });
  };

  const points: TimeSeriesPoint[] = seriesQuery.data ?? [];

  return (
    <section>
      <header className="relative mb-[24px] h-[30.8px]">
        <h1 className="page-title" style={{ marginBottom: 0 }}>
          Dashboard
        </h1>
        <div className="absolute right-0 top-[8px] flex items-center gap-2">
          <select
            aria-label="Campaigns"
            className="tc-select w-[276px]"
            value={campaignId}
            onChange={(e) => setCampaignId(e.target.value)}
          >
            <option value="">Campaigns</option>
            {(campaignsQuery.data ?? []).map((c) => (
              <option key={String(c.id)} value={String(c.id)}>
                {String(c.name ?? c.id)}
              </option>
            ))}
          </select>
          {/* #53：统一 DateRange 组件（8 预设 + 手选起止）；aria-label 保持 #47 e2e 锚点。 */}
          <div className="relative">
            <button
              type="button"
              aria-label="时间范围"
              className="tc-select flex h-[36px] w-[170px] items-center justify-between px-3 text-left"
              aria-expanded={dateOpen}
              onClick={() => setDateOpen((v) => !v)}
            >
              <span className="truncate">
                {dateValue.kind === "custom"
                  ? `${isoToDateTimeLocal(dateValue.range.sinceIso).replace("T", " ")} → ${isoToDateTimeLocal(dateValue.range.untilIso).replace("T", " ")}`
                  : (RANGES.find((r) => r.key === range)?.label ?? "Today")}
              </span>
              <Icon name="chevron" width={14} height={14} className="text-[var(--tc-muted)]" />
            </button>
            {dateOpen && (
              <DateRange
                ariaLabel="时间范围"
                value={dateValue}
                onChange={(v) => {
                  setDateValue(v);
                  if (v.kind === "preset") setRange(v.key);
                }}
                onClose={() => setDateOpen(false)}
              />
            )}
          </div>
          <select
            aria-label="对比区间"
            className="tc-select w-[170px]"
            value={compare}
            onChange={(e) => setCompare(e.target.value)}
          >
            <option value="off">No comparison</option>
            <option value="prev">Previous period</option>
            <option value="custom">Custom…</option>
          </select>
          {compare === "custom" && (
            <select
              aria-label="对比区间长度"
              className="tc-select w-[130px]"
              value={compareFactor}
              onChange={(e) => setCompareFactor(Number(e.target.value))}
            >
              {[1, 2, 3, 7, 14, 30].map((f) => (
                <option key={f} value={f}>
                  {f === 1 ? "Same length" : `${f}x longer`}
                </option>
              ))}
            </select>
          )}
          <button type="button" aria-label="刷新" className="tc-btn tc-icon-btn" onClick={refresh}>
            <Icon name="refresh" width={18} height={18} className="text-[var(--tc-text-muted)]" />
          </button>
          <details className="relative">
            <summary
              aria-label="仪表盘设置"
              className="tc-btn tc-icon-btn block cursor-pointer list-none [&::-webkit-details-marker]:hidden"
            >
              <Icon name="gear" width={18} height={18} className="mx-auto text-[var(--tc-text-muted)]" />
            </summary>
            <div className="absolute right-0 top-10 z-30 w-56 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3 shadow-lg">
              <p className="mb-2 text-sm font-medium">KPI blocks</p>
              <div className="space-y-1">
                {DASHBOARD_KPIS.map((k) => (
                  <label key={k.key} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={!hiddenKpis.includes(k.key)}
                      onChange={() =>
                        setHiddenKpis((cur) => (cur.includes(k.key) ? cur.filter((x) => x !== k.key) : [...cur, k.key]))
                      }
                    />
                    {k.label}
                  </label>
                ))}
              </div>
            </div>
          </details>
        </div>
      </header>

      <KpiCards summary={summaryQuery.data} hidden={hiddenKpis} deltas={deltas} />

      {summaryQuery.error && (
        <p className="mt-2 text-xs text-[var(--tc-warning-text)]">
          Summary failed: {(summaryQuery.error as Error).message}
        </p>
      )}

      <div className="mt-[40px]">
        <DashboardChart
          points={points}
          bucket={bucket}
          sinceIso={since}
          untilIso={until}
          compareSinceIso={compareSinceIso ?? undefined}
          compareUntilIso={since}
          comparePoints={compare === "off" ? undefined : comparePoints}
        />
        {seriesQuery.error && (
          <p className="mt-1 text-xs text-[var(--tc-neg)]">Chart failed: {(seriesQuery.error as Error).message}</p>
        )}
        {compare !== "off" && compareSeriesQuery.error && (
          <p className="mt-1 text-xs text-[var(--tc-neg)]">
            Comparison failed: {(compareSeriesQuery.error as Error).message}
          </p>
        )}
      </div>

      <div className="mt-[14px] grid grid-cols-1 gap-4 lg:grid-cols-2">
        {PANELS.map((p) => (
          <DashboardPanel key={p.dim} dim={p.dim} title={p.title} since={since} until={until} campaignId={campaignId} />
        ))}
      </div>

      <section className="tc-panel mt-4">
        <h2 className="flex h-[36.7px] items-center border-b border-[var(--tc-border)] bg-[var(--tc-surface-muted)] px-3 text-[13px] text-[var(--tc-muted)]">
          Recent Clicks
        </h2>
        <ReportGrid
          rows={recentQuery.data?.rows ?? []}
          getKey={(r) => r.clickId}
          testId="recent-clicks"
          columns={[
            {
              key: "id",
              label: RECENT_CLICK_UUID.label,
              render: (r) => <span className="font-mono text-xs">{RECENT_CLICK_UUID.value(r)}</span>,
            },
            { key: "ts", label: "Date and time", render: (r) => fmtDateTime(r.ts) },
            { key: "campaign", label: "Campaign", render: (r) => r.campaignId },
            { key: "os", label: "OS Logo", render: (r) => <DimensionValue kind="os" value={r.os} /> },
            { key: "browser", label: "Browser", render: (r) => <DimensionValue kind="browser" value={r.browser} /> },
            {
              key: "ip",
              label: RECENT_CLICK_IP.label,
              render: (r) => <span className="whitespace-nowrap font-mono text-xs">{RECENT_CLICK_IP.value(r)}</span>,
            },
            { key: "dest", label: "Destination", render: (r) => r.offerId ?? "—" },
          ]}
        />
      </section>
    </section>
  );
}
