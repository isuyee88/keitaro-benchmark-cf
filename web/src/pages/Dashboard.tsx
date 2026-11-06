import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";

import DashboardChart from "../components/DashboardChart";
import KpiCards, { DASHBOARD_KPIS } from "../components/KpiCards";
import ReportGrid from "../components/ReportGrid";
import { Icon } from "../components/icons";
import { fetchClicks } from "../lib/clicks";
import { listEntities } from "../lib/entities";
import {
  DIM_LABEL,
  RANGES,
  bucketLabel,
  fetchDimensionReport,
  fetchTimeSeriesReport,
  fmtInt,
  fmtDateTime,
  rangeHours,
  sinceFromHours,
  type Bucket,
  type ReportRow,
  type TimeSeriesPoint,
} from "../lib/report";
import { fetchSummary } from "../lib/stats";
import { summaryDeltas } from "../lib/comparison";

const PANELS = [
  { dim: "campaignId", title: "Campaign" },
  { dim: "landingId", title: "Landing page" },
  { dim: "offerId", title: "Offer" },
  { dim: "sourceId", title: "Source" },
] as const;

function PanelTable({ title, rows }: { title: string; rows: ReportRow[] }) {
  return (
    <ReportGrid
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
  campaignId,
}: {
  dim: (typeof PANELS)[number]["dim"];
  title: string;
  since: string;
  campaignId: string;
}) {
  const q = useQuery({
    queryKey: ["dash", "panel", dim, since, campaignId],
    queryFn: () => fetchDimensionReport(dim, since, { metrics: true, campaignId: campaignId || undefined }),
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
  const initialRange = useRef<string | null>(null);
  if (initialRange.current === null) {
    const r = params.get("range") ?? "24h";
    initialRange.current = RANGES.some((x) => x.key === r) ? r : "24h";
  }
  const [range, setRange] = useState(initialRange.current);
  const [campaignId, setCampaignId] = useState("");
  const [hiddenKpis, setHiddenKpis] = useState<string[]>([]);
  const since = useMemo(() => sinceFromHours(rangeHours(range)), [range]);
  const bucket: Bucket = range === "24h" ? "hour" : "day";

  // #51 对比区间：off=关；prev=前一时段（主区间同长）；custom=自定义倍数（对主区间）。
  // URL 参数 compare=off|prev|custom，刷新/分享可恢复（与 #47 range 入 URL 同模式）。
  const initialCompare = useRef<string | null>(null);
  if (initialCompare.current === null) {
    const c = params.get("compare") ?? "off";
    initialCompare.current = ["off", "prev", "custom"].includes(c) ? c : "off";
  }
  const [compare, setCompare] = useState(initialCompare.current);
  const [compareFactor, setCompareFactor] = useState(1);
  useEffect(() => {
    const next = new URLSearchParams();
    if (range !== "24h") next.set("range", range);
    if (compare !== "off") next.set("compare", compare);
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [range, compare, params, setParams]);

  const compareSinceIso = useMemo(() => {
    if (compare === "off") return null;
    // 对比区间 = [since - hours*factor, since)：同长窗口，终点即主区间起点。
    const factor = compare === "custom" ? Math.max(1, compareFactor) : 1;
    const hours = rangeHours(range) * factor;
    return new Date(Date.parse(since) - hours * 3600_000).toISOString();
  }, [compare, since, range, compareFactor]);
  const compareSummaryQuery = useQuery({
    queryKey: ["dash", "summary", compareSinceIso],
    queryFn: () => fetchSummary(compareSinceIso!),
    retry: false,
    enabled: !!compareSinceIso,
  });
  const compareSeriesQuery = useQuery({
    queryKey: ["dash", "compare-series", bucket, compareSinceIso, campaignId],
    queryFn: () =>
      fetchTimeSeriesReport(bucket, compareSinceIso!, { metrics: true, campaignId: campaignId || undefined }),
    retry: false,
    enabled: !!compareSinceIso,
  });

  const campaignsQuery = useQuery({
    queryKey: ["dash", "campaigns"],
    queryFn: () => listEntities("campaigns", 200, 0),
    retry: false,
  });

  const summaryQuery = useQuery({
    queryKey: ["dash", "summary", since],
    queryFn: () => fetchSummary(since),
    retry: false,
  });

  const deltas = useMemo(
    () => summaryDeltas(summaryQuery.data, compareSummaryQuery.data),
    [summaryQuery.data, compareSummaryQuery.data],
  );
  const comparePoints: TimeSeriesPoint[] = compareSeriesQuery.data ?? [];

  const seriesQuery = useQuery({
    queryKey: ["dash", "series", bucket, since, campaignId],
    queryFn: () => fetchTimeSeriesReport(bucket, since, { metrics: true, campaignId: campaignId || undefined }),
    retry: false,
  });

  const recentQuery = useQuery({
    queryKey: ["dash", "recent", since, campaignId],
    queryFn: () => fetchClicks({ sinceIso: since, limit: 10, campaignId: campaignId || undefined }),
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
          <select
            aria-label="时间范围"
            className="tc-select w-[170px]"
            value={range}
            onChange={(e) => setRange(e.target.value)}
          >
            {RANGES.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </select>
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
        <DashboardChart points={points} bucket={bucket} comparePoints={compare === "off" ? undefined : comparePoints} />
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
          <DashboardPanel key={p.dim} dim={p.dim} title={p.title} since={since} campaignId={campaignId} />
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
            { key: "id", label: "Event id", render: (r) => <span className="font-mono text-xs">{r.clickId}</span> },
            { key: "ts", label: "Date and time", render: (r) => fmtDateTime(r.ts) },
            { key: "campaign", label: "Campaign", render: (r) => r.campaignId },
            { key: "os", label: "OS Logo", render: (r) => r.os ?? "—" },
            { key: "browser", label: "Browser", render: (r) => r.browser ?? "—" },
            { key: "ip", label: "IP", render: () => <span title="Not captured yet (F7)">—</span> },
            { key: "dest", label: "Destination", render: (r) => r.offerId ?? "—" },
          ]}
        />
      </section>
    </section>
  );
}
