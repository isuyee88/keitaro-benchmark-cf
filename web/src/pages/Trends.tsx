import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import ColumnPicker from "../components/ColumnPicker";
import Pagination from "../components/Pagination";
import ReportGrid from "../components/ReportGrid";
import DashboardChart from "../components/DashboardChart";
import { Icon } from "../components/icons";
import { csvCell } from "../lib/csv";
import {
  bucketLabel,
  fetchTimeSeriesReport,
  fmtInt,
  fmtMoney,
  fmtPct,
  sinceFromHours,
  type Bucket,
  type TimeSeriesPoint,
} from "../lib/report";
import { useDisplayCurrency } from "../lib/display-currency";

type Segment = "Months" | "Weekdays" | "Days" | "Hours";

const SEGMENTS: Array<{ key: Segment; bucket: Bucket; hours: number }> = [
  { key: "Months", bucket: "month", hours: 24 * 365 },
  { key: "Weekdays", bucket: "weekday", hours: 24 * 30 },
  { key: "Days", bucket: "day", hours: 24 * 30 },
  { key: "Hours", bucket: "hour", hours: 24 },
];

const METRICS = [
  { key: "clicks", label: "Clicks", render: (r: TimeSeriesPoint) => fmtInt(r.clicks) },
  { key: "uniques", label: "UC (global)", render: (r: TimeSeriesPoint) => fmtInt(r.uniques) },
  { key: "conversions", label: "Conv.", render: (r: TimeSeriesPoint) => fmtInt(r.conversions) },
  { key: "revenue", label: "Revenue", render: (r: TimeSeriesPoint) => fmtMoney(r.revenue) },
  { key: "cost", label: "Cost", render: (r: TimeSeriesPoint) => fmtMoney(r.cost) },
  { key: "profit", label: "Profit/Loss (all)", render: (r: TimeSeriesPoint) => fmtMoney(r.profit) },
  { key: "cr", label: "CR", render: (r: TimeSeriesPoint) => fmtPct(r.cr) },
  { key: "epc", label: "EPC (all)", render: (r: TimeSeriesPoint) => fmtMoney(r.epc) },
  { key: "roi", label: "ROI (all)", render: (r: TimeSeriesPoint) => fmtPct(r.roi) },
] as const;

type MetricKey = (typeof METRICS)[number]["key"];

export default function Trends() {
  useDisplayCurrency();
  const [segment, setSegment] = useState<Segment>("Days");
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);
  const [visible, setVisible] = useState<MetricKey[]>(METRICS.map((m) => m.key));
  const conf = SEGMENTS.find((s) => s.key === segment)!;
  const since = useMemo(() => sinceFromHours(conf.hours), [conf.hours]);

  const { data = [], error, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["trends", conf.bucket, since],
    queryFn: () => fetchTimeSeriesReport(conf.bucket, since, { metrics: true }),
  });

  const pageRows = data.slice(page * pageSize, (page + 1) * pageSize);
  const shown = METRICS.filter((m) => visible.includes(m.key));

  const exportCsv = () => {
    const head = ["Day", ...shown.map((m) => m.label)].map(csvCell).join(",");
    const body = data.map((r) =>
      [bucketLabel(r.bucket, conf.bucket), ...shown.map((m) => String(m.render(r)))].map(csvCell).join(",")
    );
    const blob = new Blob([[head, ...body].join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `trends-${segment.toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section>
      <h1 className="sr-only">Trends</h1>
      <div className="flex items-center">
        <div className="tc-seg" role="group" aria-label="时间粒度">
          {SEGMENTS.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={segment === s.key}
              onClick={() => {
                setSegment(s.key);
                setPage(0);
              }}
            >
              {s.key}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" className="tc-btn" disabled title="Advanced filters (F7)">
            Filters
          </button>
          <button type="button" aria-label="刷新" className="tc-btn tc-icon-btn" onClick={() => void refetch()}>
            <Icon
              name="refresh"
              width={18}
              height={18}
              className={isFetching ? "animate-spin text-[#9E9E9E]" : "text-[#9E9E9E]"}
            />
          </button>
          <ColumnPicker
            columns={METRICS.map((m) => ({ key: m.key, label: m.label }))}
            visible={visible}
            onToggle={(key) =>
              setVisible((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]))
            }
            onReset={() => setVisible(METRICS.map((m) => m.key))}
          />
        </div>
      </div>

      {error && (
        <p className="mt-3 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          Trends failed: {(error as Error).message}
        </p>
      )}

      <div className="mt-[18px]">
        <DashboardChart points={data} bucket={conf.bucket} height={250} />
      </div>

      <div className="mt-[25px]">
        {isLoading ? (
          <p className="py-6 text-sm text-[#6D7174]">Loading…</p>
        ) : (
          <ReportGrid
            rows={pageRows}
            getKey={(r) => r.bucket}
            testId="trends-table"
            handle
            columns={[
              { key: "day", label: "Day", render: (r) => bucketLabel(r.bucket, conf.bucket) },
              ...shown.map((m) => ({
                key: m.key,
                label: m.label,
                align: "right" as const,
                render: m.render,
              })),
            ]}
          />
        )}
      </div>

      <Pagination
        pageSize={pageSize}
        onPageSize={(n) => {
          setPageSize(n);
          setPage(0);
        }}
        from={data.length === 0 ? 0 : page * pageSize + 1}
        to={Math.min(data.length, (page + 1) * pageSize)}
        total={data.length}
        hasPrev={page > 0}
        hasNext={(page + 1) * pageSize < data.length}
        onPrev={() => setPage((p) => Math.max(0, p - 1))}
        onNext={() => setPage((p) => p + 1)}
        onExport={exportCsv}
        exportDisabled={data.length === 0}
      />
    </section>
  );
}
