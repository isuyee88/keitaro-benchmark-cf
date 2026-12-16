// Monitoring.tsx —— #1195 D9 F3 RUM 概览面板（只读消费面）。
// 读 GET /api/admin/rum/summary（requireAdmin 保护），展示各 CWV metric 的 p75/p90/p95 与达标率。
// 纯展示、无写操作；窗口可在 24h / 7d 间切换（服务端默认窗口由 env RUM_SUMMARY_WINDOW_HOURS 决定）。
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { apiFetch } from "../../lib/api";
import { formatNumber } from "../../lib/display-format";
import { gradeRumGoodRatio, rumGradeClass, rumGradeLabel } from "../../lib/rum-grade";

interface RumMetricSummary {
  metric: "LCP" | "INP" | "CLS" | "FCP" | "TTFB";
  n: number;
  mean: number | null;
  p75: number | null;
  p90: number | null;
  p95: number | null;
  good: number | null;
  goodRatio: number | null;
}

interface RumPathStat {
  path: string;
  n: number;
  p90: number | null;
  goodRatio: number | null;
}

interface RumSummaryResponse {
  ok: boolean;
  windowMs: number;
  dataset: string;
  sampled: boolean;
  fetchedRows: number;
  metrics: RumMetricSummary[];
  topPaths: RumPathStat[];
}

const METRIC_LABEL: Partial<Record<RumMetricSummary["metric"], string>> = {
  LCP: "Largest Contentful Paint",
  INP: "Interaction to Next Paint",
  CLS: "Cumulative Layout Shift",
  FCP: "First Contentful Paint",
  TTFB: "Time To First Byte",
};

const WINDOWS = [
  { key: "24h", hours: 24 },
  { key: "7d", hours: 168 },
];

function fmt(v: number | null, unit = ""): string {
  if (v === null) return "—";
  // CLS 无量纲小数保留 3 位；其余毫秒取整。
  const digits = unit === "" ? 3 : 0;
  return `${v.toFixed(digits)}${unit}`;
}

function pct(v: number | null): string {
  if (v === null) return "—";
  return `${(v * 100).toFixed(1)}%`;
}

function WindowToggle({ hours, onChange }: { hours: number; onChange: (h: number) => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex gap-1 rounded-md border border-[var(--tc-border)] p-0.5">
      {WINDOWS.map((w) => (
        <button
          key={w.hours}
          type="button"
          onClick={() => onChange(w.hours)}
          className={`rounded px-3 py-1 text-sm ${
            hours === w.hours
              ? "bg-[var(--tc-active)] font-medium text-[var(--tc-text)]"
              : "text-[var(--tc-text)] hover:bg-[var(--tc-active)]"
          }`}
        >
          {t(`settings.monitoring.window${w.key}`, { defaultValue: w.key })}
        </button>
      ))}
    </div>
  );
}

function MetricCard({ m }: { m: RumMetricSummary }) {
  const { t } = useTranslation();
  const unit = m.metric === "CLS" ? "" : "ms";
  const grade = m.goodRatio !== null ? gradeRumGoodRatio(m.goodRatio) : "unknown";
  return (
    <div className="rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-4">
      <div className="flex items-baseline justify-between">
        <span className="font-medium text-[var(--tc-text)]">{m.metric}</span>
        <span className="text-xs text-[var(--tc-muted)]">n={formatNumber(m.n)}</span>
      </div>
      <div className="text-xs text-[var(--tc-muted)]">
        {t(`settings.monitoring.metric.${m.metric}`, { defaultValue: METRIC_LABEL[m.metric] ?? m.metric })}
      </div>
      <dl className="mt-3 space-y-1 text-sm">
        <Row k="p75" v={fmt(m.p75, unit)} />
        <Row k="p90" v={fmt(m.p90, unit)} />
        <Row k="p95" v={fmt(m.p95, unit)} />
        <Row k="mean" v={fmt(m.mean, unit)} />
      </dl>
      {m.goodRatio !== null ? (
        <div className="mt-3 border-t border-[var(--tc-border)] pt-2 text-sm">
          <span className="text-[var(--tc-muted)]">
            {t("settings.monitoring.goodRate", {
              good: formatNumber(m.good ?? 0),
              n: formatNumber(m.n),
              defaultValue: `Good rate (${m.good}/${m.n})`,
            })}
          </span>
          <span className={`ml-2 font-medium ${rumGradeClass(grade)}`} data-testid={`rum-grade-${m.metric}`}>
            {pct(m.goodRatio)} · {rumGradeLabel(grade)}
          </span>
        </div>
      ) : (
        <div className="mt-3 border-t border-[var(--tc-border)] pt-2 text-xs text-[var(--tc-muted)]">
          {t("settings.monitoring.noThreshold", { defaultValue: "No official good threshold" })}
        </div>
      )}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between">
      <dt className="text-[var(--tc-muted)]">{k}</dt>
      <dd className="text-[var(--tc-text)]">{v}</dd>
    </div>
  );
}

function TopPaths({ list }: { list: RumPathStat[] }) {
  const { t } = useTranslation();
  if (list.length === 0) return null;
  return (
    <section className="mt-6" data-testid="rum-top-paths">
      <h2 className="mb-2 text-sm font-semibold text-[var(--tc-text)]">
        {t("settings.monitoring.topPaths", { defaultValue: "LCP by path (top)" })}
      </h2>
      <ul className="divide-y divide-[var(--tc-border)] overflow-hidden rounded-md border border-[var(--tc-border)]">
        {list.map((p) => {
          const grade = gradeRumGoodRatio(p.goodRatio);
          return (
            <li key={p.path} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <code className="min-w-0 flex-1 truncate text-[var(--tc-text)]">{p.path}</code>
              <span className="text-xs text-[var(--tc-muted)]">n={formatNumber(p.n)}</span>
              <span className="text-right text-[var(--tc-text)] sm:w-20">p90 {fmt(p.p90, "ms")}</span>
              <span className={`text-right sm:w-32 ${rumGradeClass(grade)}`}>
                {pct(p.goodRatio)} · {rumGradeLabel(grade)}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function Monitoring() {
  const { t } = useTranslation();
  const [hours, setHours] = useState<number>(24);
  const q = useQuery({
    queryKey: ["rum-summary", hours],
    queryFn: () => apiFetch<RumSummaryResponse>(`/api/admin/rum/summary?hours=${hours}`),
    retry: false,
  });

  return (
    <div className="mx-auto w-full max-w-6xl">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--tc-text)]">
            {t("settings.monitoring.title", { defaultValue: "RUM / Core Web Vitals" })}
          </h1>
          <p className="text-sm text-[var(--tc-muted)]">
            {t("settings.monitoring.subtitle", {
              dataset: q.data?.dataset ?? "keitaro_rum_events",
              defaultValue: `Real-user measurements (web-vitals), read-only overview · data source ${q.data?.dataset ?? "keitaro_rum_events"}`,
            })}
          </p>
        </div>
        <WindowToggle hours={hours} onChange={setHours} />
      </div>

      {q.isLoading ? (
        <p role="status" className="text-sm text-[var(--tc-muted)]">
          {t("settings.monitoring.loading", { defaultValue: "Loading…" })}
        </p>
      ) : q.error ? (
        <div
          role="alert"
          data-testid="rum-error"
          className="flex flex-wrap items-center gap-3 rounded-md border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] px-3 py-2 text-sm text-[var(--tc-neg)]"
        >
          <span>
            {t("settings.monitoring.loadFailed", {
              message: (q.error as Error).message,
              defaultValue: `Failed to load RUM overview: ${(q.error as Error).message}`,
            })}
          </span>
          <Button variant="default" onClick={() => void q.refetch()} loading={q.isFetching}>
            {t("common.retry", { defaultValue: "Retry" })}
          </Button>
        </div>
      ) : !q.data || q.data.metrics.length === 0 ? (
        <p className="text-sm text-[var(--tc-muted)]">
          {t("settings.monitoring.empty", { defaultValue: "No RUM samples in this window." })}
        </p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="rum-metric-cards">
            {q.data.metrics.map((m) => (
              <MetricCard key={m.metric} m={m} />
            ))}
          </div>
          <TopPaths list={q.data.topPaths} />
          {q.data.sampled && (
            <p className="mt-4 text-xs text-[var(--tc-warning-text)]">
              {t("settings.monitoring.sampled", {
                rows: formatNumber(q.data.fetchedRows),
                defaultValue: `Sample size reached the fetch limit (${q.data.fetchedRows} rows); percentiles approximate the most recent subset.`,
              })}
            </p>
          )}
        </>
      )}
    </div>
  );
}
