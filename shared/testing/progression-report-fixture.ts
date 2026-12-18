/**
 * @module shared/testing/progression-report-fixture
 * Deterministic progression report test fixtures.
 */
import type {
  ProgressionReportRequest,
  ProgressionState,
  ProgressionSummary,
  ProgressionReason,
} from "../progression-report-contract";

/** UI/decoder fixture only: this is never evidence of business capture availability. */
export function progressionReportFixture(
  request: ProgressionReportRequest,
  state: ProgressionState = "not_enabled",
  values = { lpViews: 1.25, lpClicks: 2.5, offerVisits: 3.25 },
): { ok: true; summary: ProgressionSummary } {
  const range = { since: request.since, until: request.until };
  const midpoint = new Date((Date.parse(range.since) + Date.parse(range.until)) / 2).toISOString();
  const reason: ProgressionReason | null =
    state === "not_enabled"
      ? "capture_not_enabled"
      : state === "pending"
        ? "awaiting_data"
        : state === "partial"
          ? "coverage_incomplete"
          : state === "unavailable"
            ? "query_failed"
            : null;
  const metric = (value: number | null, ctr = false): ProgressionSummary["metrics"]["lpViews"] => ({
    value: state === "available" ? value : null,
    state,
    reason: state === "available" ? (ctr && value === null ? ("zero_denominator" as const) : null) : reason,
  });
  const coveredIntervals =
    state === "available" || state === "pending"
      ? [range]
      : state === "partial"
        ? [{ since: range.since, until: midpoint }]
        : [];
  const missingIntervals =
    state === "available" || state === "pending"
      ? []
      : [{ since: state === "partial" ? midpoint : range.since, until: range.until, reason: reason! }];
  return {
    ok: true,
    summary: {
      version: "progression-report.v1",
      schema: "progression.v1",
      basis: "server-response-prepared-v1",
      population: "instrumented-v2",
      scope: { campaignId: request.campaignId, flowId: request.flowId },
      requestedRange: range,
      timeAxis: "analytics-engine-timestamp",
      metrics: {
        lpViews: metric(values.lpViews),
        lpClicks: metric(values.lpClicks),
        lpCtr: metric(values.lpViews === 0 ? null : (100 * values.lpClicks) / values.lpViews, true),
        offerVisits: metric(values.offerVisits),
      },
      capture: {
        state,
        generation: state === "not_enabled" || state === "unavailable" ? null : "fixture-only-generation",
        evidence: state === "not_enabled" || state === "unavailable" ? null : "fixture-only-authority",
      },
      coverage: { complete: missingIntervals.length === 0, coveredIntervals, missingIntervals },
      queryState: state === "available" ? "ready" : state === "unavailable" ? "unavailable" : "not_queried",
      source: state === "available" ? "ae" : null,
      sampling: { mode: "adaptive", weighting: "automatic", exact: false },
      checkedAt: new Date(Math.max(Date.now(), Date.parse(request.until))).toISOString(),
      dataAsOf: state === "available" ? range.until : null,
      stale: false,
    },
  };
}
