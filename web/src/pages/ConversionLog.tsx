/**
 * @module web/src/pages/ConversionLog
 * Conversions log viewer with filtering, column ordering/sizing, sorting, pagination, and CSV export.
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { readStorageJson, writeStorageJson } from "../lib/storage";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { ActionIcon, Button, Group, TextInput } from "@mantine/core";

import ColumnPicker from "../components/ColumnPicker";
import PageHeader from "../components/PageHeader";
import QueryErrorNotice from "../components/QueryErrorNotice";
import EntityRefLink from "../components/EntityRefLink";
import LogTextCell, { isCopyableLogColumn } from "../components/LogTextCell";
import ToneValue from "../components/ToneValue";
import StatusBadge from "../components/StatusBadge";
import { logEntityForColumn } from "../lib/entity-link";
import LogRecordDetails from "../components/LogRecordDetails";
import LogQuickFilterBar, { LogDateRangeTrigger } from "../components/LogQuickFilterBar";
import ConversionStatusHistory from "../components/ConversionStatusHistory";
import { conversionDetails } from "../lib/log-details";
import { logCellText, logColumnLabel } from "../lib/log-columns";
import { useLogDetails } from "../lib/use-log-details";
import { useLogQuery, useLogSearchInput } from "../lib/use-log-query";
import { useDisplayTimezone } from "../lib/display-timezone";
import {
  MAX_LOG_SEARCH_LENGTH,
  parseConversionCursor,
  readLogLocation,
  resetLogObservation,
  writeLogLocation,
} from "../lib/log-query";
import { orderedColumns } from "../lib/column-order";
import { useTableColumnOrder } from "../lib/use-table-column-order";
import { queryKeys } from "../lib/query-keys";
import FilterDialog from "../components/FilterDialog";
import MantineLogTable, { type MantineLogColumn } from "../components/MantineLogTable";
import MantinePager from "../components/MantinePager";
import { Icon } from "../components/icons";
import { beginCsvExport, downloadRowsCsvAndRecord } from "../lib/exports";
import { collectConversionsForExport } from "../lib/log-export";
import {
  ALL_CONVERSION_COLUMN_KEYS,
  CONVERSION_COLUMNS,
  CONVERSION_SORTABLE_KEYS,
  DEFAULT_CONVERSION_COLUMNS,
  conversionSortKey,
  conversionsToCsv,
  fetchConversions,
  loadConversionColumns,
  saveConversionColumns,
  type ConversionColumnKey,
  type ConversionCursor,
} from "../lib/conversions";
import {
  appendLogSortParams,
  appendVisibleColsParams,
  parseLogSortParams,
  parseVisibleColsParam,
} from "../lib/report-url-state";

type ConversionLogSort = { key: ConversionColumnKey; dir: "asc" | "desc" } | null;

/** Conversions log page with URL-synced sorting, column visibility, and cursor/offset pagination. */
export default function ConversionLog() {
  const [params] = useSearchParams();
  const { search, hash } = useLocation();
  const navigate = useNavigate();
  // #141-B：排序入 URL（与 ClickLog 同一契约）——刷新/分享/后退恢复；白名单外回落默认排序。
  const parsed = parseLogSortParams(params, CONVERSION_SORTABLE_KEYS);
  const sort: ConversionLogSort =
    parsed && (CONVERSION_SORTABLE_KEYS as readonly string[]).includes(parsed.key)
      ? { key: parsed.key as ConversionColumnKey, dir: parsed.dir }
      : null;
  const onSortChange = (next: ConversionLogSort) => {
    const nextParams = appendLogSortParams(resetLogObservation(readLogLocation(search, hash)), next);
    nextParams.set("snapshot", new Date().toISOString());
    // 排序切换会换 queryKey 并重置分页：flushSync 让 URL 与 React 状态同帧提交，
    // 否则过渡窗口内旧 handler（旧 sort/旧数据）会在「切排序后立刻翻页」时覆盖新 URL。
    void navigate(writeLogLocation(nextParams), { flushSync: true });
  };
  const urlCols = parseVisibleColsParam(params, ALL_CONVERSION_COLUMN_KEYS);
  const onColsChange = (cols: string[] | null) => {
    void navigate({ search: appendVisibleColsParams(new URLSearchParams(params), cols).toString(), hash });
  };
  return <ConversionLogView sort={sort} onSortChange={onSortChange} urlCols={urlCols} onColsChange={onColsChange} />;
}

function ConversionLogView({
  sort,
  onSortChange,
  urlCols,
  onColsChange,
}: {
  sort: ConversionLogSort;
  onSortChange: (next: ConversionLogSort) => void;
  urlCols: string[] | null;
  onColsChange: (cols: string[] | null) => void;
}) {
  // #1148：订阅展示时区（同 ClickLog）。
  useDisplayTimezone();
  const { t } = useTranslation();
  const [savedColumns] = useState(loadConversionColumns);
  const columnSource = urlCols?.join(",") ?? "";
  const [columnState, setColumnState] = useState(() => ({
    source: columnSource,
    visible: urlCols?.length ? (urlCols as ConversionColumnKey[]) : savedColumns,
  }));
  if (columnState.source !== columnSource) {
    setColumnState({
      source: columnSource,
      visible: urlCols?.length ? (urlCols as ConversionColumnKey[]) : savedColumns,
    });
  }
  const visible = columnState.visible;
  const log = useLogQuery<ConversionCursor & { contextSnapshotIso?: string }>(
    "conversions",
    parseConversionCursor,
    Boolean(sort),
    visible,
  );
  const { filters, dateRange, pageSize, page, cursor, since, until, search } = log;
  const [searchInput, setSearchInput] = useLogSearchInput(log.search, log.applySearch);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const columns = useTableColumnOrder("conversion-table", ALL_CONVERSION_COLUMN_KEYS, visible);
  const [widths, setWidths] = useState<Record<string, number>>(() =>
    readStorageJson<Record<string, number>>("log.widths.conversions.v1", {}),
  );
  useEffect(() => {
    writeStorageJson("log.widths.conversions.v1", widths);
  }, [widths]);
  const { contextSnapshotIso } = log;

  const query = useQuery({
    // #141-B：sort 属请求契约——变化换缓存键并重置分页（游标只对默认 created_at 排序有效）。
    queryKey: [
      ...queryKeys.logs.conversions({
        since,
        until,
        filters,
        pageSize,
        cursor,
        page,
        sort,
        contextSnapshotIso,
        revision: log.revision,
      }),
      search,
    ],
    queryFn: () =>
      fetchConversions({
        sinceIso: since,
        untilIso: until,
        ...(sort
          ? { sort: conversionSortKey(sort.key) ?? undefined, order: sort.dir, offset: page * pageSize }
          : { cursor }),
        filters,
        idSearch: search || undefined,
        limit: pageSize,
        contextSnapshotIso,
      }),
    retry: false,
    enabled: !log.error && log.ready,
    placeholderData: keepPreviousData,
  });

  const rows = log.error || !log.ready ? [] : (query.data?.rows ?? []);
  const hasError = Boolean(query.error) || Boolean(log.error);
  const details = useLogDetails(
    rows,
    JSON.stringify([since, until, filters, pageSize, page, cursor, sort, contextSnapshotIso, search, log.revision]),
    Boolean(log.error || query.error || query.isFetching || !log.ready),
  );
  const visibleColumns = useMemo(
    () => orderedColumns(CONVERSION_COLUMNS, columns.order).filter((column) => visible.includes(column.key)),
    [visible, columns.order],
  );
  const visibleKeys = visibleColumns.map((column) => column.key);

  const changeColumns = (next: ConversionColumnKey[]) => {
    const ordered = [...new Set(next)].filter((key) => ALL_CONVERSION_COLUMN_KEYS.includes(key));
    const finalCols: ConversionColumnKey[] = ordered.length > 0 ? ordered : ["createdAt"];
    columns.preserve();
    setColumnState({ source: columnSource, visible: finalCols });
    saveConversionColumns(finalCols);
    onColsChange(finalCols);
  };
  const toggleColumn = (key: ConversionColumnKey) =>
    changeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key]);

  // #494：导出覆盖当前检索条件下的全部匹配行（跨页），不再只导出屏幕上的这一页。
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const exportCsv = async () => {
    const notify = beginCsvExport(setExportNote);
    setExporting(true);
    setExportNote(null);
    try {
      const result = await collectConversionsForExport({
        sinceIso: since,
        untilIso: until,
        contextSnapshotIso,
        filters,
        idSearch: search || undefined,
        // UI 列键与服务端白名单不同名（unique→isUnique、status→conversionType）；
        // 必须与页面查询走同一映射，否则 unique 导出 400、status 导出顺序与屏幕不一致。
        ...(sort ? { sort: conversionSortKey(sort.key) ?? undefined, order: sort.dir } : {}),
      });
      downloadRowsCsvAndRecord(
        `conversions-log-${dateRange.kind === "preset" ? dateRange.key : "custom"}.csv`,
        result.rows,
        (rows) => conversionsToCsv(rows, visibleColumns),
        { onNotice: notify, rowLimitReached: result.truncated },
      );
    } catch (e) {
      notify(
        t("common.exportFailed", {
          message: (e as Error).message,
          defaultValue: `Export failed: ${(e as Error).message}`,
        }),
      );
    } finally {
      setExporting(false);
    }
  };

  const qc = useQueryClient();
  const prefetchNext = () => {
    if (query.isFetching) return;
    const d = query.data;
    if (!d?.nextBefore || !log.canAdvance || log.error || !log.ready) return;
    const nextCursor = sort ? undefined : { before: d.nextBefore, beforeId: d.nextBeforeId ?? undefined };
    void qc
      .prefetchQuery({
        queryKey: [
          ...queryKeys.logs.conversions({
            since,
            until,
            filters,
            pageSize,
            cursor: sort ? cursor : nextCursor,
            page: page + 1,
            sort,
            contextSnapshotIso,
            revision: log.revision,
          }),
          search,
        ],
        queryFn: () =>
          fetchConversions({
            sinceIso: since,
            untilIso: until,
            ...(sort
              ? { sort: conversionSortKey(sort.key) ?? undefined, order: sort.dir, offset: (page + 1) * pageSize }
              : { cursor: nextCursor }),
            filters,
            idSearch: search || undefined,
            limit: pageSize,
            contextSnapshotIso,
          }),
        staleTime: 25_000,
      })
      .catch(() => {});
  };

  const next = () => {
    if (query.isFetching) return;
    const d = query.data;
    if (!d?.nextBefore) return;
    if (sort) {
      // #141-B：排序模式 = OFFSET 分页，页码即偏移，无需游标（与 ClickLog #35 同一契约）。
      log.next();
      return;
    }
    const nextCursor = {
      before: d.nextBefore,
      beforeId: d.nextBeforeId ?? undefined,
    };
    log.next(nextCursor);
  };

  // #141-B：仅白名单列可排序（missing 列无值不可排，派生诊断列不在服务端白名单）。
  const toggleSort = (key: ConversionColumnKey) => {
    if (!CONVERSION_SORTABLE_KEYS.includes(key)) return;
    onSortChange(sort?.key === key ? { key, dir: sort.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" });
  };

  const logWidths: Record<string, number> = {
    createdAt: 168,
    conversionId: 130,
    clickId: 120,
    ip: 320,
    userAgent: 220,
  };
  const logColumns: MantineLogColumn<(typeof rows)[number]>[] = visibleColumns.map((column) => ({
    key: column.key,
    label: logColumnLabel(column.key, column.label),
    width: logWidths[column.key] ?? 140,
    sortable: CONVERSION_SORTABLE_KEYS.includes(column.key),
    missing: column.missing,
    interactive: !column.missing && Boolean(logEntityForColumn(column.key)),
    render: (row) => {
      const entity = logEntityForColumn(column.key);
      if (!column.missing && entity) {
        const id = String((row as unknown as Record<string, unknown>)[column.key] ?? "");
        const label = column.value(row);
        return (
          <span className="block max-w-[280px] truncate" title={String(label)}>
            <EntityRefLink entity={entity} id={id} label={label} />
          </span>
        );
      }
      const text = String(column.value(row));
      if (column.missing) {
        return (
          <span title={t("logs.column.notStoredConversion", { defaultValue: "Not stored for this conversion" })}>
            —
          </span>
        );
      }
      if (column.key === "revenue" || column.key === "payout") {
        const numeric = column.key === "revenue" ? row.revenue : row.payout;
        return <ToneValue value={numeric} text={text} />;
      }
      if (column.key === "status") {
        const stateKey = (row.conversionType || row.status || "").toLowerCase();
        const badgeState =
          stateKey === "sale" || stateKey === "approved" || stateKey === "deposit"
            ? "success"
            : stateKey === "rejected" || stateKey === "trash"
              ? "failed"
              : stateKey === "lead" || stateKey === "registration"
                ? "pending"
                : stateKey;
        return <StatusBadge state={badgeState} label={logCellText(column.key, text)} />;
      }
      return (
        <LogTextCell
          text={text}
          display={logCellText(column.key, text)}
          copyable={column.key !== visibleColumns[0]?.key && isCopyableLogColumn(column.key)}
        />
      );
    },
  }));

  if (!log.ready) return null;

  return (
    <section className="flex min-h-[calc(100vh-88px)] flex-col">
      <PageHeader
        title={t("pageTitle.conversionsLog", "Conversions log")}
        className="tc-log-toolbar mb-3 flex flex-wrap items-center gap-2"
        titleClassName="!mb-0 mr-2 shrink-0"
        actionsClassName="ml-auto flex flex-wrap shrink-0 items-center justify-end gap-2"
        actions={
          <>
            <LogDateRangeTrigger dateRange={dateRange} onChange={(nextRange) => log.apply(filters, nextRange)} />
            <ActionIcon
              type="button"
              variant="default"
              size="input-sm"
              aria-label={t("logs.refresh", { defaultValue: "Refresh" })}
              className="tc-icon-btn"
              disabled={query.isFetching}
              onClick={log.refresh}
            >
              <Icon
                name="refresh"
                width={18}
                height={18}
                className={
                  query.isFetching ? "animate-spin text-[var(--tc-text-muted)]" : "text-[var(--tc-text-muted)]"
                }
              />
            </ActionIcon>
            <ColumnPicker
              columns={CONVERSION_COLUMNS.map((c) => ({
                key: c.key,
                label: logColumnLabel(c.key, c.label),
                missing: c.missing,
              }))}
              visible={visibleKeys}
              onToggle={toggleColumn}
              onChange={changeColumns}
              onReorder={columns.reorder}
              onReset={() => {
                setColumnState({ source: columnSource, visible: DEFAULT_CONVERSION_COLUMNS });
                saveConversionColumns(DEFAULT_CONVERSION_COLUMNS);
                onColsChange(DEFAULT_CONVERSION_COLUMNS);
                columns.reset(DEFAULT_CONVERSION_COLUMNS);
              }}
            />
          </>
        }
      >
        <Button
          type="button"
          variant="default"
          size="sm"
          className="shrink-0"
          onClick={() => setFiltersOpen(true)}
          data-testid="filters"
        >
          {t("logs.filters", { defaultValue: "Filters" })}
          {filters.length > 0 ? ` (${filters.length})` : ""}
        </Button>
        <LogQuickFilterBar
          scope="conversions"
          filters={filters}
          dateRange={dateRange}
          onApply={log.apply}
          showDate={false}
        />
        <TextInput
          type="search"
          size="sm"
          aria-label={t("logs.searchConversionsAria", { defaultValue: "Search conversions by ID" })}
          data-testid="conversions-search"
          placeholder={t("logs.searchPlaceholder", { defaultValue: "Search ID…" })}
          className="tc-log-search"
          value={searchInput}
          maxLength={MAX_LOG_SEARCH_LENGTH}
          onChange={(e) => setSearchInput(e.currentTarget.value)}
        />
      </PageHeader>

      {!log.error && (
        <QueryErrorNotice scope="log" error={query.error} fetching={query.isFetching} onRetry={() => query.refetch()} />
      )}
      {log.error && (
        <p className="mt-3 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]">
          {t("logs.conversionsFailed", { message: log.error, defaultValue: `Conversions failed: ${log.error}` })}
          {log.error && (
            <Button type="button" variant="default" size="xs" className="ml-2" onClick={log.resetQuery}>
              {t("logs.resetQuery", { defaultValue: "Reset query" })}
            </Button>
          )}
        </p>
      )}

      <div className="mt-[11px] flex-1">
        <MantineLogTable
          tableId="conversion-table"
          columns={logColumns}
          rows={rows}
          getKey={(row) => row.conversionId}
          order={columns.order}
          widths={widths}
          onOrderChange={columns.reorder}
          onWidthsChange={setWidths}
          sort={sort}
          onSort={(key) => toggleSort(key as ConversionColumnKey)}
          onRowClick={(event, row) => details.onRowClick(event, row)}
          firstColumnDetail={{
            open: details.open,
            disabled: Boolean(query.error || query.isFetching),
            label: (row) =>
              t("logs.viewConversionDetails", {
                id: row.conversionId,
                defaultValue: "View conversion details " + row.conversionId,
              }),
          }}
          loading={query.isFetching}
          emptyText={
            query.isLoading || query.isFetching
              ? t("logs.empty.loading", { defaultValue: "Loading…" })
              : hasError
                ? ""
                : search || filters.length > 0
                  ? t("logs.empty.noConversionsMatch", { defaultValue: "No conversions match the current query" })
                  : t("logs.empty.noConversions", { defaultValue: "No conversions" })
          }
        />
      </div>

      {!hasError && !query.isLoading && !query.isFetching && rows.length === 0 && (search || filters.length > 0) && (
        <Group gap="xs" mt="sm" data-testid="log-empty-actions">
          {search && (
            <Button variant="subtle" size="xs" data-testid="clear-search" onClick={() => log.applySearch("")}>
              {t("logs.clearSearch", { defaultValue: "Clear search" })}
            </Button>
          )}
          {filters.length > 0 && (
            <Button variant="subtle" size="xs" data-testid="clear-filters" onClick={() => log.apply([], dateRange)}>
              {t("logs.clearFilters", { defaultValue: "Clear filters" })}
            </Button>
          )}
        </Group>
      )}

      <MantinePager
        sticky
        pageSize={pageSize}
        pageSizeOptions={[25, 50, 100]}
        onPageSize={log.setPageSize}
        from={rows.length === 0 ? 0 : page * pageSize + 1}
        to={page * pageSize + rows.length}
        hasPrev={page > 0}
        hasNext={log.canAdvance && !log.error && log.ready && Boolean(query.data?.nextBefore) && !query.isFetching}
        onPrev={log.previous}
        onNext={next}
        onPrefetchNext={prefetchNext}
        onExport={exportCsv}
        exportLabel={
          exporting
            ? t("logs.export.exporting", { defaultValue: "Exporting…" })
            : t("logs.export.matching", { defaultValue: "Export matching rows" })
        }
        exportDisabled={rows.length === 0 || exporting || query.isFetching || Boolean(query.error)}
      />

      {exportNote && (
        <p role="status" data-testid="export-note" className="mt-2 text-xs text-[var(--tc-muted)]">
          {exportNote}
        </p>
      )}

      {filtersOpen && (
        <FilterDialog
          scope="conversions"
          value={filters}
          dateRange={dateRange}
          onApply={log.apply}
          onClose={() => setFiltersOpen(false)}
        />
      )}
      {details.selected && (
        <LogRecordDetails
          title={t("logs.conversionDetailsTitle", { defaultValue: "Conversion details" })}
          fields={conversionDetails(details.selected).map((field) => ({
            ...field,
            label: logColumnLabel(field.key, field.label),
          }))}
          onClose={details.close}
        >
          <ConversionStatusHistory key={details.selected.id} conversionId={details.selected.id} />
        </LogRecordDetails>
      )}
    </section>
  );
}
