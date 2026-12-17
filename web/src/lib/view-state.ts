/**
 * @module web/lib/view-state
 * Shared data-view classification (#1641 Steps 3–5) used by report/trends view states.
 *
 * Loading wins over a stale error; an active request error is never classified as `empty`, so an
 * outage cannot be mistaken for "no rows match the current filters".
 */

/** View-state classification for data-backed panels, ordered by precedence. */
export type DataViewStateKind = "loading" | "error" | "empty" | "ready";

/** Classify a data view. Loading wins over a stale error; error wins over an empty result. */
export function resolveDataViewStateKind(params: {
  isLoading: boolean;
  error: unknown;
  itemCount: number;
}): DataViewStateKind {
  if (params.isLoading) return "loading";
  if (params.error) return "error";
  if (params.itemCount <= 0) return "empty";
  return "ready";
}
