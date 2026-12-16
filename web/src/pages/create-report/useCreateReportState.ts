/**
 * @module web/src/pages/create-report/useCreateReportState
 * State management, URL synchronization, and user actions for CreateReport.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";

import type { DateRangeValue } from "../../components/DateRange";
import { type BulkBlockItem, blockRuleTypeForDim } from "../../components/ReportRowActions";
import { customRangeFromQueryValues } from "../../lib/calendar";
import { loadColumnPreferences } from "../../lib/column-preferences";
import { useDisplayCurrency } from "../../lib/display-currency";
import { downloadRowsCsvAndRecord } from "../../lib/exports";
import {
  ENTITY_DIMENSION_KEYS,
  FILTERABLE_DIMS,
  GROUPING_DIMS,
  isGroupingDim,
  presetRange,
  type ConversionTimeBasis,
  type Dim,
  type FilterableDim,
  type GroupingDim,
  type RangeKey,
  type ReportFilters,
  type SavedReportPreset,
} from "../../lib/report";
import { createReportQueryParams, parseCreateReportQuery, type CreateReportUrlState } from "../../lib/report-url-state";
import { isRumOnlyQuery } from "../../../../shared/report-capabilities";
import { toCsv } from "./reportColumns";
import {
  COLUMN_PREFERENCES,
  DEFAULT_VISIBLE,
  buildReportSearchParams,
  computeAppliedDateKey,
  computeUrlSignature,
  dimLabel,
  isRumCompatibleDim,
  isRumCompatibleFilterDim,
  persistLastConfig,
  readLastConfig,
  type AppliedReportConfig,
} from "./types";
import { useReportColumnsAndQuery } from "./useCreateReportQuery";

function useUrlDerivedReportConfig(params: URLSearchParams) {
  const prefill = useMemo(() => {
    const dim = params.get("dim") as Dim | null;
    const value = (params.get("value") ?? "").trim().slice(0, 128);
    return dim && isGroupingDim(dim) && ENTITY_DIMENSION_KEYS.has(dim) && value ? { dim, value } : null;
  }, [params]);
  const urlState = useMemo(() => parseCreateReportQuery(params), [params]);
  const applied = useMemo<AppliedReportConfig | null>(() => {
    if (urlState) {
      const custom = customRangeFromQueryValues(params.get("since"), params.get("until"));
      return {
        dims: urlState.dims,
        dateRange: custom
          ? { kind: "custom", range: custom }
          : { kind: "preset", key: presetRange(params.get("range")) ?? "24h" },
        filters: urlState.filters,
        timeBasis: urlState.timeBasis,
      };
    }
    return prefill
      ? {
          dims: [prefill.dim],
          dateRange: { kind: "preset", key: "24h" as RangeKey },
          filters: { [prefill.dim]: prefill.value },
        }
      : null;
  }, [urlState, params, prefill]);
  return { prefill, urlState, applied };
}

function useUrlDraftSync(
  urlState: CreateReportUrlState | null,
  applied: AppliedReportConfig | null,
  urlSignature: string,
  appliedDateKey: string,
  setGroups: React.Dispatch<React.SetStateAction<Array<GroupingDim | "">>>,
  setDateRange: React.Dispatch<React.SetStateAction<DateRangeValue>>,
  setFilters: React.Dispatch<React.SetStateAction<ReportFilters>>,
) {
  const syncedRef = useRef("");
  const syncedDimsRef = useRef("");
  const syncedDateRef = useRef("");
  useEffect(() => {
    if (!urlState || !applied || !urlSignature) return;
    const dimsKey = urlState.dims.join(",");
    if (syncedDimsRef.current !== dimsKey) {
      syncedDimsRef.current = dimsKey;
      setGroups((cur) => {
        const joined = cur.filter((x): x is GroupingDim => Boolean(x)).join(",");
        return joined === dimsKey ? cur : ([...urlState.dims, "", "", "", ""].slice(0, 5) as Array<GroupingDim | "">);
      });
    }
    if (syncedDateRef.current !== appliedDateKey) {
      syncedDateRef.current = appliedDateKey;
      setDateRange(applied.dateRange);
    }
    if (syncedRef.current === urlSignature) return;
    syncedRef.current = urlSignature;
    setFilters(urlState.filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: sync URL-derived state only when urlSignature/appliedDateKey change
  }, [urlSignature, appliedDateKey]);
}

function useRowSelectionState(activeApplied: AppliedReportConfig | null) {
  const [selectedRows, setSelectedRows] = useState<Record<string, BulkBlockItem>>({});
  const selectionKey = activeApplied ? computeUrlSignature(activeApplied) : "";
  const [selectionKeyState, setSelectionKeyState] = useState(selectionKey);
  if (selectionKeyState !== selectionKey) {
    setSelectionKeyState(selectionKey);
    setSelectedRows({});
  }
  const activeBlockTarget = useMemo(() => {
    const dimsList = activeApplied?.dims ?? [];
    const blockIdx = dimsList.findIndex((d) => blockRuleTypeForDim(d) !== null);
    const blockType = blockIdx >= 0 ? blockRuleTypeForDim(dimsList[blockIdx]) : null;
    const campIdx = dimsList.indexOf("campaignId");
    const hasCamp = campIdx >= 0 || Boolean(activeApplied?.filters?.campaignId);
    return blockType && hasCamp ? { blockIdx, blockType, campIdx } : null;
  }, [activeApplied]);
  return { selectedRows, setSelectedRows, activeBlockTarget };
}

function useReportDraftState(prefill: { dim: Dim; value: string } | null, applied: AppliedReportConfig | null) {
  const [groups, setGroups] = useState<Array<GroupingDim | "">>(() =>
    prefill ? [prefill.dim, "", "", "", ""] : ["", "", "", "", ""],
  );
  const [filters, setFilters] = useState<ReportFilters>(() => (prefill ? { [prefill.dim]: prefill.value } : {}));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [dateRange, setDateRange] = useState<DateRangeValue>({ kind: "preset", key: "24h" as RangeKey });
  const [timeBasis, setTimeBasis] = useState<ConversionTimeBasis>("conversion");
  const [dateOpen, setDateOpen] = useState(false);
  const [pageSize, setPageSize] = useState(25);
  const [visible, setVisible] = useState(() => loadColumnPreferences(COLUMN_PREFERENCES));
  const [autoRan, setAutoRan] = useState(false);
  const [autoApplied, setAutoApplied] = useState<AppliedReportConfig | null>(null);
  const [autoRunHandled, setAutoRunHandled] = useState(false);
  if (!autoRunHandled) {
    setAutoRunHandled(true);
    const last = !applied && !prefill ? readLastConfig() : null;
    if (last) {
      setAutoApplied(last);
      setGroups([...last.dims, "", "", "", ""].slice(0, 5) as Array<GroupingDim | "">);
      setFilters(last.filters);
      setDateRange(last.dateRange);
      setTimeBasis(last.timeBasis ?? "conversion");
      setAutoRan(true);
    }
  }
  if (applied && autoApplied) setAutoApplied(null);
  return {
    groups,
    setGroups,
    filters,
    setFilters,
    filtersOpen,
    setFiltersOpen,
    dateRange,
    setDateRange,
    timeBasis,
    setTimeBasis,
    dateOpen,
    setDateOpen,
    pageSize,
    setPageSize,
    visible,
    setVisible,
    autoRan,
    autoApplied,
    setAutoApplied,
  };
}

function useCreateReportActions({
  dims,
  applied,
  activeApplied,
  draft,
  colQuery,
  changePage,
  setParams,
  setExportNote,
  t,
}: {
  dims: GroupingDim[];
  applied: AppliedReportConfig | null;
  activeApplied: AppliedReportConfig | null;
  draft: ReturnType<typeof useReportDraftState>;
  colQuery: ReturnType<typeof useReportColumnsAndQuery>;
  changePage: (next: number) => void;
  setParams: ReturnType<typeof useSearchParams>[1];
  setExportNote: (note: string | null) => void;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  const create = () => {
    if (dims.length === 0) return;
    changePage(0);
    setParams(buildReportSearchParams(dims, draft.filters, draft.dateRange, draft.timeBasis));
    persistLastConfig(dims, draft.filters, draft.dateRange, draft.timeBasis);
  };
  const applyFilters = (nextFilters: ReportFilters) => {
    draft.setFilters(nextFilters);
    changePage(0);
    if (applied) {
      setParams(
        createReportQueryParams(new URLSearchParams(window.location.search), {
          dims: applied.dims,
          filters: nextFilters,
          timeBasis: applied.timeBasis,
        }),
      );
    } else if (draft.autoApplied) {
      draft.setAutoApplied({ ...draft.autoApplied, filters: nextFilters });
    }
  };
  const applySavedPreset = (preset: SavedReportPreset) => {
    const nextDims = preset.dims.filter((d): d is GroupingDim => GROUPING_DIMS.includes(d as GroupingDim));
    if (nextDims.length === 0) return;
    const nextFilters = Object.fromEntries(
      Object.entries(preset.filters).filter(([k]) => FILTERABLE_DIMS.includes(k as FilterableDim)),
    ) as ReportFilters;
    const nextBasis: ConversionTimeBasis = preset.timeBasis === "click" ? "click" : "conversion";
    const custom = customRangeFromQueryValues(preset.since, preset.until);
    const nextRange: DateRangeValue = custom
      ? { kind: "custom", range: custom }
      : { kind: "preset", key: presetRange(preset.range) ?? "24h" };
    draft.setGroups([...nextDims, "", "", "", ""].slice(0, 5) as Array<GroupingDim | "">);
    draft.setFilters(nextFilters);
    draft.setTimeBasis(nextBasis);
    draft.setDateRange(nextRange);
    if (preset.columns?.length) colQuery.changeColumns(preset.columns);
    changePage(0);
    setParams(buildReportSearchParams(nextDims, nextFilters, nextRange, nextBasis));
  };
  const exportCsv = () => {
    if (colQuery.query.data?.truncated || colQuery.query.isFetching || colQuery.query.error) return;
    downloadRowsCsvAndRecord(
      `report-${(activeApplied?.dims ?? []).join("-") || "none"}.csv`,
      colQuery.rows,
      (items) =>
        toCsv(
          items,
          activeApplied?.dims ?? [],
          colQuery.shown,
          colQuery.gridOrder,
          colQuery.query.data?.labels ?? {},
          (d) => dimLabel(d, t),
        ),
      { onNotice: setExportNote },
    );
  };
  return { create, applyFilters, applySavedPreset, exportCsv };
}

/**
 * Encapsulates all CreateReport state, URL sync, query fetching, column preferences, and user actions.
 */
export function useCreateReportState() {
  useDisplayCurrency();
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const { prefill, urlState, applied } = useUrlDerivedReportConfig(params);
  const draft = useReportDraftState(prefill, applied);
  const [pageState, setPageState] = useState<{ signature: string; page: number }>({ signature: "", page: 0 });
  const [exportNote, setExportNote] = useState<string | null>(null);

  const urlSignature = useMemo(() => computeUrlSignature(applied), [applied]);
  const appliedDateKey = computeAppliedDateKey(applied);
  const [prevSignature, setPrevSignature] = useState(urlSignature);
  if (prevSignature !== urlSignature) {
    setPrevSignature(urlSignature);
    setPageState({ signature: urlSignature, page: 0 });
    draft.setTimeBasis(applied?.timeBasis ?? "conversion");
  }
  const page = pageState.signature === urlSignature ? pageState.page : 0;
  const changePage = (next: number) => setPageState({ signature: urlSignature, page: Math.max(0, next) });

  useUrlDraftSync(
    urlState,
    applied,
    urlSignature,
    appliedDateKey,
    draft.setGroups,
    draft.setDateRange,
    draft.setFilters,
  );

  const activeApplied = applied ?? draft.autoApplied;
  const colQuery = useReportColumnsAndQuery(activeApplied, page, draft.pageSize, draft.visible, draft.setVisible);
  const selection = useRowSelectionState(activeApplied);
  const dims = useMemo(() => draft.groups.filter((g): g is GroupingDim => Boolean(g)), [draft.groups]);
  const draftRumOnly = isRumOnlyQuery(dims, draft.filters);
  const hasAeOnlyDraft =
    !draftRumOnly &&
    (dims.some((d) => !isRumCompatibleDim(d)) ||
      Object.entries(draft.filters).some(
        ([k, v]) => Boolean(v) && !isRumCompatibleFilterDim(k as Parameters<typeof isRumCompatibleFilterDim>[0]),
      ));

  const { create, applyFilters, applySavedPreset, exportCsv } = useCreateReportActions({
    dims,
    applied,
    activeApplied,
    draft,
    colQuery,
    changePage,
    setParams,
    setExportNote,
    t,
  });
  // Reset only filters; applied dims/time basis and the URL date window stay untouched (#1538).
  const resetFilters = () => applyFilters({});

  return {
    t,
    ...draft,
    page,
    changePage,
    exportNote,
    activeApplied,
    ...colQuery,
    DEFAULT_VISIBLE,
    dims,
    draftRumOnly,
    hasAeOnlyDraft,
    create,
    applyFilters,
    resetFilters,
    applySavedPreset,
    ...selection,
    exportCsv,
  };
}
