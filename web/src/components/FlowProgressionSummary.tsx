/**
 * @module web/src/components/FlowProgressionSummary
 * Flow 转化漏斗推进指标（LP Views / Clicks / CTR / Offer Visits）摘要面板。
 */
import { Button } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { ProgressionReportRequest } from "../../../shared/progression-report-contract";
import { currentFormatLocale } from "../lib/display-format";
import {
  fetchProgressionSummary,
  formatProgressionMetric,
  progressionQueryKey,
  progressionStateLabel,
} from "../lib/progression";

const metrics = [
  { key: "lpViews", labelKey: "ui.LP views" },
  { key: "lpClicks", labelKey: "ui.LP clicks" },
  { key: "lpCtr", labelKey: "ui.LP CTR" },
  { key: "offerVisits", labelKey: "flowProgression.metric.offerVisits" },
] as const;

/** 展示指定 Flow 在时间窗口内的推进指标汇总并支持手动刷新。 */
export default function FlowProgressionSummary({
  request,
  flowName,
  onRefresh,
}: {
  request: ProgressionReportRequest;
  flowName: string;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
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
      aria-label={t("flowProgression.aria", { name: flowName })}
      data-testid="flow-progression-summary"
      data-campaign-id={request.campaignId}
      data-flow-id={request.flowId}
      data-state={query.isFetching ? "loading" : query.isError ? "error" : result?.capture.state}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{t("flowProgression.title", { name: flowName })}</h3>
        <Button
          type="button"
          size="xs"
          variant="default"
          className="ml-auto"
          disabled={query.isFetching}
          onClick={onRefresh}
        >
          {t("flowProgression.refresh")}
        </Button>
      </div>
      <p className="mt-1 text-xs text-[var(--tc-muted)]">
        {t("flowProgression.window", { since: request.since, until: request.until })}
      </p>
      {query.isFetching ? (
        <p role="status" className="mt-3 text-sm">
          {t("flowProgression.loading")}
        </p>
      ) : query.isError ? (
        <p role="alert" className="mt-3 text-sm text-[var(--tc-danger)]">
          {t("flowProgression.loadFailed")}
        </p>
      ) : (
        result && (
          <p role="status" className="mt-3 text-sm">
            {progressionStateLabel(result.capture.state, (key, defaultValue, values) =>
              t(key, defaultValue, values ?? {}),
            )}
          </p>
        )
      )}
      <dl className="mt-3 grid grid-cols-2 gap-3 xl:grid-cols-4">
        {metrics.map(({ key, labelKey }) => (
          <div key={key}>
            <dt className="text-xs text-[var(--tc-muted)]">{t("flowProgression.estimated", { label: t(labelKey) })}</dt>
            <dd className="mt-1 text-lg tabular-nums" data-testid={`flow-progression-${key}`}>
              {result ? formatProgressionMetric(result.metrics[key], key === "lpCtr", currentFormatLocale()) : "—"}
            </dd>
          </div>
        ))}
      </dl>
      {result?.metrics.lpCtr.reason === "zero_denominator" && (
        <p className="mt-2 text-xs text-[var(--tc-muted)]">{t("flowProgression.zeroDenominator")}</p>
      )}
    </section>
  );
}
