/**
 * @module web/src/components/entity-list/useEntityRowAndIoActions
 * Row-level duplicate, CSV export, and shared cell text formatting hook for MantineEntityList.
 */
import { useCallback, useState } from "react";
import { useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";

import type { DateRangeValue } from "../../components/DateRange";
import { csvCell } from "../../lib/csv";
import { createEntity, listAllEntities, type EntityName, type EntityRow } from "../../lib/entities";
import { refreshEntityCache } from "../../lib/entity-cache";
import { entityExportMetricGap, LP_METRIC_KEYS, type ListColumn } from "../../lib/entity-ui";
import { beginCsvExport, downloadRowsCsvAndRecord } from "../../lib/exports";
import type { LandingProgressionRow, ReportRow } from "../../lib/report";

import { entityCellText as formatCellText } from "./cellText";
import { EXPORT_MAX_ROWS, buildEntityStats, entityTr, type EntityUiSpec, type PendingConfirm } from "./types";
import { useDomainAndGroupRowActions, useOfferCsvImport } from "./useEntityExtraActions";

/** Input parameters for `useEntityRowAndIoActions`. */
export interface UseEntityRowAndIoActionsParams {
  name: EntityName;
  ui: EntityUiSpec;
  visibleColumns: ListColumn[];
  listFilters: Record<string, unknown>;
  sortOptions: Record<string, unknown>;
  flowsColumnVisible: boolean;
  dateValue: DateRangeValue;
  urlRange: string;
  stats: Map<string, ReportRow>;
  statsQ: UseQueryResult<ReportRow[], Error>;
  landingLpQ: UseQueryResult<Map<string, LandingProgressionRow>, Error>;
  statsQueryKey: readonly unknown[];
  landingLpQueryKey: readonly unknown[];
  sourceNames: Map<string, string>;
  networkNames: Map<string, string>;
  assertOfferReadSession: () => void;
  assertCampaignReadSession: () => void;
  assertListSession: () => void;
  assertOfferWriteSession: () => void;
  openConfirm: (request: PendingConfirm) => void;
  onResetCsvInput: () => void;
}

async function ensureEntityExportMetrics({
  qc,
  name,
  visibleColumns,
  statsQ,
  landingLpQ,
  statsQueryKey,
  landingLpQueryKey,
}: {
  qc: QueryClient;
  name: EntityName;
  visibleColumns: ListColumn[];
  statsQ: UseQueryResult<ReportRow[], Error>;
  landingLpQ: UseQueryResult<Map<string, LandingProgressionRow>, Error>;
  statsQueryKey: readonly unknown[];
  landingLpQueryKey: readonly unknown[];
}): Promise<Map<string, ReportRow>> {
  const metricColumnsVisible = visibleColumns.some((column) => column.metric != null);
  const lpMetricColumnsVisible =
    name === "landings" && visibleColumns.some((column) => column.metric != null && LP_METRIC_KEYS.has(column.metric));
  let statsSuccess = statsQ.isSuccess;
  let lpSuccess = landingLpQ.isSuccess;
  const nextGap = () =>
    entityExportMetricGap({
      metricColumnsVisible,
      lpMetricColumnsVisible,
      stats: { isSuccess: statsSuccess },
      landingProgression: { isSuccess: lpSuccess },
    });
  let gap = nextGap();
  if (gap === "stats") {
    const result = await statsQ.refetch({ cancelRefetch: false });
    statsSuccess = result.isSuccess;
    if (!statsSuccess) {
      throw new Error(
        entityTr("entityList.metricsUnavailable", "metrics are unavailable ({{message}}); export was cancelled", {
          message: result.error?.message ?? entityTr("entityList.requestFailed", "request failed"),
        }),
      );
    }
    gap = nextGap();
  }
  if (gap === "landing-progression") {
    const result = await landingLpQ.refetch({ cancelRefetch: false });
    lpSuccess = result.isSuccess;
    if (!lpSuccess) {
      throw new Error(
        entityTr(
          "entityList.landingMetricsUnavailable",
          "landing metrics are unavailable ({{message}}); export was cancelled",
          { message: result.error?.message ?? entityTr("entityList.requestFailed", "request failed") },
        ),
      );
    }
  }
  const freshStats = qc.getQueryData<ReportRow[]>(statsQueryKey) ?? statsQ.data;
  const freshLp = qc.getQueryData<Map<string, LandingProgressionRow>>(landingLpQueryKey) ?? landingLpQ.data;
  return buildEntityStats(freshStats, freshLp, name);
}

async function exportAllEntityCsv(
  params: UseEntityRowAndIoActionsParams,
  qc: QueryClient,
  entityCellText: (col: ListColumn, row: EntityRow, statsMap?: Map<string, ReportRow>, statsReady?: boolean) => string,
  setExportBusy: React.Dispatch<React.SetStateAction<boolean>>,
  setExportError: React.Dispatch<React.SetStateAction<string | null>>,
) {
  const { name, visibleColumns, listFilters, sortOptions, flowsColumnVisible, dateValue, urlRange } = params;
  const notify = beginCsvExport(setExportError);
  setExportBusy(true);
  setExportError(null);
  try {
    params.assertOfferReadSession();
    params.assertListSession();
    const exportStats = await ensureEntityExportMetrics({ qc, ...params });
    params.assertListSession();
    const all = await listAllEntities(
      name,
      {
        ...listFilters,
        includeCapacity: name === "offers" ? true : undefined,
        includeFlowCounts: flowsColumnVisible ? true : undefined,
        ...sortOptions,
      },
      { maxRows: EXPORT_MAX_ROWS, beforePage: params.assertListSession },
    );
    params.assertListSession();
    const head = visibleColumns.map((column) => csvCell(column.label)).join(",");
    const rangeKey = dateValue.kind === "preset" ? dateValue.key : urlRange;
    params.assertListSession();
    downloadRowsCsvAndRecord(
      `${name}-${rangeKey}.csv`,
      all,
      (rows) =>
        [
          head,
          ...rows.map((row) =>
            visibleColumns.map((column) => csvCell(entityCellText(column, row, exportStats, true))).join(","),
          ),
        ].join("\r\n"),
      { onNotice: notify },
    );
  } catch (error) {
    notify(
      entityTr("entityList.exportFailed", "Export failed: {{message}}. No file was downloaded.", {
        message: (error as Error).message,
      }),
    );
  } finally {
    setExportBusy(false);
  }
}

async function exportSingleEntityRow(
  row: EntityRow,
  params: UseEntityRowAndIoActionsParams,
  qc: QueryClient,
  entityCellText: (col: ListColumn, row: EntityRow, statsMap?: Map<string, ReportRow>, statsReady?: boolean) => string,
  exportBusy: boolean,
  setExportBusy: React.Dispatch<React.SetStateAction<boolean>>,
  setExportError: React.Dispatch<React.SetStateAction<string | null>>,
) {
  if (exportBusy) return;
  const { name, visibleColumns } = params;
  setExportBusy(true);
  try {
    params.assertOfferReadSession();
    params.assertCampaignReadSession();
    params.assertListSession();
    const exportStats = await ensureEntityExportMetrics({ qc, ...params });
    params.assertListSession();
    const head = visibleColumns.map((column) => csvCell(column.label)).join(",");
    downloadRowsCsvAndRecord(
      `${name}-${row.id}.csv`,
      [row],
      (rows) =>
        [
          head,
          ...rows.map((r) =>
            visibleColumns.map((column) => csvCell(entityCellText(column, r, exportStats, true))).join(","),
          ),
        ].join("\r\n"),
      { onNotice: setExportError },
    );
  } catch (error) {
    setExportError(
      entityTr("entityList.exportFailed", "Export failed: {{message}}. No file was downloaded.", {
        message: (error as Error).message,
      }),
    );
  } finally {
    setExportBusy(false);
  }
}

/**
 * Manages row actions, CSV import/export, and shared cell text formatting.
 */
export function useEntityRowAndIoActions(params: UseEntityRowAndIoActionsParams) {
  const { name, ui, stats, statsQ, sourceNames, networkNames, openConfirm, onResetCsvInput } = params;
  const qc = useQueryClient();
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [duplicateBusyId, setDuplicateBusyId] = useState<string | null>(null);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);

  const csvImport = useOfferCsvImport(onResetCsvInput);
  const domainGroupActions = useDomainAndGroupRowActions(name, openConfirm);

  const duplicate = async (row: EntityRow) => {
    setDuplicateBusyId(String(row.id));
    setDuplicateError(null);
    try {
      params.assertOfferWriteSession();
      const payload: Record<string, unknown> = { ...row };
      delete payload.id;
      delete payload.created_at;
      delete payload.updated_at;
      const nameKey = ui.columns.find((column) => column.kind === "name")?.key ?? "name";
      payload[nameKey] = `${String(row[nameKey] ?? row.id)} (copy)`;
      await createEntity(name, payload);
      params.assertOfferWriteSession();
      await refreshEntityCache(qc, name, [String(row.id)]);
      params.assertOfferWriteSession();
      await qc.invalidateQueries({ queryKey: ["entities", name] });
    } catch (error) {
      setDuplicateError((error as Error).message || entityTr("entityList.duplicateFailed", "duplicate failed"));
    } finally {
      setDuplicateBusyId(null);
    }
  };

  const entityCellText = useCallback(
    (
      column: ListColumn,
      row: EntityRow,
      statsMap: Map<string, ReportRow> = stats,
      statsReady: boolean = statsQ.isSuccess,
    ) => formatCellText({ name, column, row, statsMap, statsReady, sourceNames, networkNames }),
    [name, stats, statsQ.isSuccess, sourceNames, networkNames],
  );

  return {
    exportBusy,
    exportError,
    setExportError,
    duplicateBusyId,
    duplicateError,
    setDuplicateError,
    ...csvImport,
    ...domainGroupActions,
    duplicate,
    entityCellText,
    exportCsv: () => exportAllEntityCsv(params, qc, entityCellText, setExportBusy, setExportError),
    exportRow: (row: EntityRow) =>
      exportSingleEntityRow(row, params, qc, entityCellText, exportBusy, setExportBusy, setExportError),
  };
}
