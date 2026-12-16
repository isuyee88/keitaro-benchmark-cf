/**
 * @module web/src/components/ui-blocks/interactionSync
 * Issue #1641 Steps 3–5: pure interaction-state helpers shared by log/report data shells.
 *
 * 1. Filter changes reset pagination so users never land on an empty stale page.
 * 2. A selected detail record is reconciled against the current filtered result set.
 * 3. Request/link failures (`error`) are kept distinct from "no data under current filters"
 *    (`empty`) so an outage is never mistaken for zero traffic/conversions.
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

/** True when a filter signature changed and the page cursor must reset to the first page. */
export function shouldResetPageOnFilterChange(prevFilterKey: string, nextFilterKey: string): boolean {
  return prevFilterKey !== nextFilterKey;
}

/**
 * Keep the selected detail id only while it still exists in the current list; otherwise clear it
 * so the detail panel cannot show a record filtered out of the visible result set.
 */
export function reconcileSelectedRecordId<T extends { id: string | number }>(
  selectedId: string | number | null | undefined,
  items: ReadonlyArray<T>,
): string | number | null {
  if (selectedId === null || selectedId === undefined) return null;
  const exists = items.some((item) => item.id === selectedId);
  return exists ? selectedId : null;
}
