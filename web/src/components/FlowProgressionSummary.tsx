import { useQuery } from "@tanstack/react-query";
import type { ProgressionReportRequest } from "../../../shared/progression-report-contract";
import {
  fetchProgressionSummary,
  formatProgressionMetric,
  progressionQueryKey,
  progressionStateLabel,
} from "../lib/progression";

const metrics = [
  { key: "lpViews", label: "LP views" },
  { key: "lpClicks", label: "LP clicks" },
  { key: "lpCtr", label: "LP CTR" },
  { key: "offerVisits", label: "Offer visits" },
] as const;
export default function FlowProgressionSummary({
  request,
  flowName,
}: {
  request: ProgressionReportRequest;
  flowName: string;
}) {
  const query = useQuery({
    queryKey: progressionQueryKey(request),
    queryFn: ({ signal }) => fetchProgressionSummary(request, signal),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: false,
    placeholderData: undefined,
    gcTime: 0,
  });
  // Also hide a prior success during an explicit refresh or any failed request.
  const result = query.isFetching || query.isError ? undefined : query.data;
  return (
    <section
      className="mt-4 rounded border border-[var(--tc-border)] p-4"
      aria-label={`LP/Offer progression for ${flowName}`}
      data-testid="flow-progression-summary"
      data-campaign-id={request.campaignId}
      data-flow-id={request.flowId}
      data-state={query.isFetching ? "loading" : query.isError ? "error" : result?.capture.state}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">LP/Offer progression · {flowName}</h3>
        <button
          type="button"
          className="tc-btn ml-auto text-xs"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          刷新 LP/Offer 指标
        </button>
      </div>
      <p className="mt-1 text-xs text-[var(--tc-muted)]">
        {request.since} — {request.until}（UTC，按事件时间）
      </p>
      {query.isFetching ? (
        <p role="status" className="mt-3 text-sm">
          正在读取 LP/Offer 指标…
        </p>
      ) : query.isError ? (
        <p role="alert" className="mt-3 text-sm text-[var(--tc-danger)]">
          LP/Offer 指标读取失败，请稍后手动刷新。
        </p>
      ) : (
        result && (
          <p role="status" className="mt-3 text-sm">
            {progressionStateLabel(result.capture.state)}
          </p>
        )
      )}
      <dl className="mt-3 grid grid-cols-2 gap-3 xl:grid-cols-4">
        {metrics.map(({ key, label }) => (
          <div key={key}>
            <dt className="text-xs text-[var(--tc-muted)]">{label}（估计）</dt>
            <dd className="mt-1 text-lg tabular-nums" data-testid={`flow-progression-${key}`}>
              {result ? formatProgressionMetric(result.metrics[key], key === "lpCtr") : "—"}
            </dd>
          </div>
        ))}
      </dl>
      {result?.metrics.lpCtr.reason === "zero_denominator" && (
        <p className="mt-2 text-xs text-[var(--tc-muted)]">没有 LP views，无法计算 CTR。</p>
      )}
    </section>
  );
}
