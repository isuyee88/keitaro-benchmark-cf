/**
 * @module web/src/pages/trends/useTrendsUrlState
 * URL query-parameter synchronization hook for Trends granularity, filters, grouping, time basis, and date range.
 */
import { useEffect, useMemo } from "react";
import { useSearchParams } from "react-router";
import type { DateRangeValue } from "../../components/DateRange";
import { customRangeFromQueryValues } from "../../lib/calendar";
import { presetRange, type ConversionTimeBasis, type Dim } from "../../lib/report";
import { parseTrendsQuery, trendsQueryParams, type TrendsUrlState } from "../../lib/report-url-state";
import { applyTrendsDateParams } from "./trendsHelpers";

/**
 * Reads, canonicalizes, and updates Trends state stored in URL search parameters.
 */
export function useTrendsUrlState() {
  const [params, setParams] = useSearchParams();
  const queryState = useMemo(() => parseTrendsQuery(params), [params]);
  const segmentKey = queryState.segmentKey;
  const filters = queryState.filters;
  const groupDim: Dim | null = queryState.dim ?? null;
  const timeBasis: ConversionTimeBasis = queryState.timeBasis ?? "conversion";
  const dateValue: DateRangeValue = useMemo(() => {
    const custom = customRangeFromQueryValues(params.get("since"), params.get("until"));
    if (custom) return { kind: "custom", range: custom };
    return { kind: "preset", key: presetRange(params.get("range")) ?? "30d" };
  }, [params]);

  const updateQuery = (patch: Partial<TrendsUrlState & { dateValue: DateRangeValue }>) => {
    const current = new URLSearchParams(window.location.search);
    const next = trendsQueryParams(current, {
      segmentKey: patch.segmentKey ?? segmentKey,
      filters: patch.filters ?? filters,
      dim: patch.dim !== undefined ? patch.dim : queryState.dim,
      timeBasis: patch.timeBasis !== undefined ? patch.timeBasis : timeBasis,
    });
    applyTrendsDateParams(next, patch.dateValue ?? dateValue);
    setParams(next);
  };

  useEffect(() => {
    if (new URLSearchParams(window.location.search).toString() !== params.toString()) return;
    const canonical = trendsQueryParams(params, { segmentKey, filters, dim: queryState.dim, timeBasis });
    applyTrendsDateParams(canonical, dateValue);
    if (canonical.toString() !== params.toString()) setParams(canonical, { replace: true });
  }, [params, segmentKey, filters, queryState.dim, timeBasis, dateValue, setParams]);

  return { segmentKey, filters, groupDim, timeBasis, dateValue, updateQuery };
}
