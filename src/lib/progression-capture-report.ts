import {
  disabledProgressionSummary,
  type ProgressionReportRequest,
  type ProgressionSummary,
} from "../../shared/progression-report-contract";
import { readCaptureEpochs } from "./progression-capture";
import { deriveProgressionMetrics, readProgressionAggregate } from "./progression-report";
import { progressionDataset } from "./progression-query";
import type { Env } from "../types";

/** 覆盖窗口与遗留区间推导：命中 epoch 的 enabledAt/disabledAt 裁剪 + missing 区间。 */
function resolveCoverageWindow(
  request: ProgressionReportRequest,
  epoch: { enabledAt: string; disabledAt: string | null },
  history: ReturnType<typeof readCaptureEpochs> extends Promise<infer T> ? T : never,
): {
  since: string;
  until: string;
  missing: ProgressionSummary["coverage"]["missingIntervals"];
  complete: boolean;
} | null {
  if (!history.ok) return null;
  const since = epoch.enabledAt > request.since ? epoch.enabledAt : request.since;
  const until = epoch.disabledAt !== null && epoch.disabledAt < request.until ? epoch.disabledAt : request.until;
  const missing: ProgressionSummary["coverage"]["missingIntervals"] = [
    ...(since > request.since ? [{ since: request.since, until: since, reason: "coverage_incomplete" as const }] : []),
    ...(until < request.until ? [{ since: until, until: request.until, reason: "coverage_incomplete" as const }] : []),
  ];
  return { since, until, missing, complete: missing.length === 0 && history.epochs.length === 1 };
}

/** 统一 null 指标（partial/pending 状态 + 原因）。 */
function nullMetric(state: "partial" | "pending", reason: "coverage_incomplete" | "awaiting_data") {
  return { value: null as null, state, reason };
}

/** 把零聚合的待观测态整理成指标矩阵。 */
function waitingMetrics(state: "partial" | "pending", complete: boolean) {
  const reason = complete ? ("awaiting_data" as const) : ("coverage_incomplete" as const);
  return {
    lpViews: nullMetric(state, reason),
    lpClicks: nullMetric(state, reason),
    lpCtr: nullMetric(state, reason),
    offerVisits: nullMetric(state, reason),
  };
}

/** v1 deliberately reports one generation. Unsupported portions of a multi-epoch range remain missing. */
export async function readCapturedProgressionSummary(
  env: Pick<Env, "DB" | "ENVIRONMENT" | "CF_VERSION_METADATA" | "ANALYTICS_SQL">,
  request: ProgressionReportRequest,
  checkedAt: string,
): Promise<ProgressionSummary> {
  const role = progressionDataset(env.ENVIRONMENT);
  if (!role) return disabledProgressionSummary(request, checkedAt, "environment_unknown");
  const history = await readCaptureEpochs(
    env,
    { campaignId: request.campaignId, flowId: request.flowId },
    { since: request.since, until: request.until },
  );
  if (!history.ok) return disabledProgressionSummary(request, checkedAt, "coverage_unknown");
  const epoch = history.epochs.find(
    (row) => row.enabledAt < request.until && (row.disabledAt === null || row.disabledAt > request.since),
  );
  if (!epoch) return disabledProgressionSummary(request, checkedAt);
  const window = resolveCoverageWindow(request, epoch, history);
  if (!window) return disabledProgressionSummary(request, checkedAt, "coverage_unknown");
  const summary: ProgressionSummary = {
    ...disabledProgressionSummary(request, checkedAt),
    capture: { state: window.complete ? "pending" : "partial", generation: epoch.generation, evidence: epoch.evidence },
    metrics: waitingMetrics(window.complete ? "pending" : "partial", window.complete),
    coverage: {
      complete: window.complete,
      coveredIntervals: [{ since: window.since, until: window.until }],
      missingIntervals: window.missing,
    },
  };
  if (!window.complete) return summary;
  const read = await readProgressionAggregate(
    env.ANALYTICS_SQL,
    role,
    { campaignId: request.campaignId, flowId: request.flowId },
    request,
    epoch.generation,
  );
  if (read.queryState !== "ready")
    return {
      ...disabledProgressionSummary(request, checkedAt, read.reason),
      capture: { state: "unavailable", generation: epoch.generation, evidence: epoch.evidence },
      coverage: summary.coverage,
    };
  const queried = { ...summary, queryState: "ready" as const, source: "ae" as const, dataAsOf: checkedAt };
  // A successful zero query is not a durable acknowledgement that all writes were ingested.
  if (
    read.aggregate.events === 0 &&
    (epoch.ingestionUntil === null || epoch.ingestionUntil < request.until || epoch.ingestionEvidence === null)
  )
    return queried;
  const metrics = deriveProgressionMetrics(read.aggregate);
  const availableMetric = (value: number | null, reason: "zero_denominator" | null = null) => ({
    value,
    state: "available" as const,
    reason,
  });
  return {
    ...queried,
    capture: { ...queried.capture, state: "available" },
    metrics: {
      lpViews: availableMetric(metrics.lpViews),
      lpClicks: availableMetric(metrics.lpClicks),
      lpCtr: availableMetric(metrics.lpCtr, metrics.lpCtr === null ? "zero_denominator" : null),
      offerVisits: availableMetric(metrics.offerVisits),
    },
  };
}
