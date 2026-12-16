/**
 * @module web/src/lib/report-view-state
 * Issue #1641 Steps 3–5: view-state resolution for report/trends tables.
 * Keeps request failures distinct from settled empty results and from the blank CreateReport state.
 */
import { resolveDataViewStateKind, type DataViewStateKind } from "../components/ui-blocks/interactionSync";

/** Report table view state: blank builder (`noQuery`) plus the shared loading/error/empty/ready kinds. */
export type ReportViewStateKind = "noQuery" | DataViewStateKind;

/**
 * Classify a report/trends table. Loading wins over a stale error; an active request error is
 * never reported as `empty`, so an outage cannot be mistaken for "no rows match".
 */
export function resolveReportViewState(params: {
  hasAppliedQuery: boolean;
  isLoading: boolean;
  error: unknown;
  rowCount: number;
}): ReportViewStateKind {
  if (!params.hasAppliedQuery) return "noQuery";
  return resolveDataViewStateKind({
    isLoading: params.isLoading,
    error: params.error,
    itemCount: params.rowCount,
  });
}

/** True when at least one non-empty filter value is applied, so a reset-filters action can help. */
export function canResetReportFilters<T extends object>(filters: T | undefined): boolean {
  return Object.values(filters ?? {}).some((value) => typeof value === "string" && value.length > 0);
}
