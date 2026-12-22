/**
 * @module web/src/pages/ClickLog
 * Clicks log viewer with filtering, column ordering/sizing, sorting, pagination, and CSV/HTML export.
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionIcon, Button, Group, TextInput } from "@mantine/core";
import { readStorageJson, writeStorageJson } from "../lib/storage";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useSearchParams } from "react-router";

import ColumnPicker from "../components/ColumnPicker";
import PageHeader from "../components/PageHeader";
import QueryErrorNotice from "../components/QueryErrorNotice";
import LogRecordDetails from "../components/LogRecordDetails";
import LogQuickFilterBar, { LogDateRangeTrigger } from "../components/LogQuickFilterBar";
import { clickDetails } from "../lib/log-details";
import { logCellText, logColumnLabel } from "../lib/log-columns";
import { useLogDetails } from "../lib/use-log-details";
import DimensionValue from "../components/DimensionValue";
import EntityRefLink from "../components/EntityRefLink";
import LogTextCell, { isCopyableLogColumn } from "../components/LogTextCell";
import { dimensionKindForColumn } from "../lib/dimension-visuals";
import { logEntityForColumn } from "../lib/entity-link";
import { useLogQuery, useLogSearchInput } from "../lib/use-log-query";
import {
  MAX_LOG_SEARCH_LENGTH,
  parseClickCursor,
  readLogLocation,
  resetLogObservation,
  writeLogLocation,
} from "../lib/log-query";
import { orderedColumns } from "../lib/column-order";
import { estimateAutoColumnWidth } from "../lib/column-auto-width";
import { useTableColumnOrder } from "../lib/use-table-column-order";
import { queryKeys } from "../lib/query-keys";
import FilterDialog from "../components/FilterDialog";
import MantineLogTable, { type MantineLogColumn } from "../components/MantineLogTable";
import MantinePager from "../components/MantinePager";
import { Icon } from "../components/icons";
import { beginCsvExport, downloadRowsCsvAndRecord } from "../lib/exports";
import { collectClicksForExport, downloadServerClicksExport } from "../lib/log-export";
import { useDisplayCurrency } from "../lib/display-currency";
import { useDisplayTimezone } from "../lib/display-timezone";
import {
  ALL_COLUMN_KEYS,
  CLICK_COLUMNS,
  CLICK_SORTABLE_KEYS,
  DEFAULT_CLICK_COLUMNS,
  clicksToCsv,
  fetchClicks,
  loadVisibleColumns,
  saveVisibleColumns,
  type ClickColumnKey,
  type ClickCursor,
} from "../lib/clicks";
import {
  appendLogSortParams,
  appendVisibleColsParams,
  parseLogSortParams,
  parseVisibleColsParam,
} from "../lib/report-url-state";

type ClickLogSort = { key: ClickColumnKey; dir: "asc" | "desc" } | null;

/** Clicks log page with URL-synced sorting, column visibility, and cursor/offset pagination. */
export default function ClickLog() {
  const [params] = useSearchParams();
  const { search, hash } = useLocation();
  const navigate = useNavigate();
  // #141 余项：排序入 URL——刷新/分享/后退恢复；白名单校验失败回落默认排序（表示层状态 fail-open）。
  // parse 返回的 key 是 string，此处用 CLICK_SORTABLE_KEYS 的字面量类型收窄（白名单本身即 ClickColumnKey 子集）。
  const parsed = parseLogSortParams(params, CLICK_SORTABLE_KEYS);
  const sort: ClickLogSort =
    parsed && (CLICK_SORTABLE_KEYS as readonly string[]).includes(parsed.key)
      ? { key: parsed.key as ClickColumnKey, dir: parsed.dir }
      : null;
  const onSortChange = (next: ClickLogSort) => {
    const nextParams = appendLogSortParams(resetLogObservation(readLogLocation(search, hash)), next);
    nextParams.set("snapshot", new Date().toISOString());
    // 同 ConversionLog：排序切换换 queryKey 并重置分页，flushSync 避免过渡期内旧 handler 覆盖新 URL。
    void navigate(writeLogLocation(nextParams), { flushSync: true });
  };
  const urlCols = parseVisibleColsParam(params, ALL_COLUMN_KEYS);
  const onColsChange = (cols: string[] | null) => {
    void navigate({ search: appendVisibleColsParams(new URLSearchParams(params), cols).toString(), hash });
  };
  return <ClickLogView sort={sort} onSortChange={onSortChange} urlCols={urlCols} onColsChange={onColsChange} />;
}

function ClickLogView({
  sort,
  onSortChange,
  urlCols,
  onColsChange,
}: {
  sort: ClickLogSort;
  onSortChange: (next: ClickLogSort) => void;
  urlCols: string[] | null;
  onColsChange: (cols: string[] | null) => void;
}) {
  useDisplayCurrency();
  // #1148：订阅展示时区——异步加载/设置变化后重渲染，时间列不再停留在 UTC。
  useDisplayTimezone();
  const { t } = useTranslation();
  const [savedColumns] = useState(loadVisibleColumns);
  const columnSource = urlCols?.join(",") ?? "";
  const [columnState, setColumnState] = useState(() => ({
    source: columnSource,
    visible: urlCols?.length ? (urlCols as ClickColumnKey[]) : savedColumns,
  }));
  if (columnState.source !== columnSource) {
    setColumnState({ source: columnSource, visible: urlCols?.length ? (urlCols as ClickColumnKey[]) : savedColumns });
  }
  const visible = columnState.visible;
  const log = useLogQuery<ClickCursor>("clicks", parseClickCursor, Boolean(sort), visible);
  const { filters, dateRange, pageSize, page, cursor, since, until, search } = log;
  const [searchInput, setSearchInput] = useLogSearchInput(log.search, log.applySearch);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const columns = useTableColumnOrder("click-table", ALL_COLUMN_KEYS, visible);
  const [widths, setWidths] = useState<Record<string, number>>(() =>
    readStorageJson<Record<string, number>>("log.widths.clicks.v1", {}),
  );
  useEffect(() => {
    writeStorageJson("log.widths.clicks.v1", widths);
  }, [widths]);

  const query = useQuery({
    // #35：sort 属于请求契约的一部分——变化必须换缓存键并重置分页（游标只对旧排序有效）。
    queryKey: [
      ...queryKeys.logs.clicks({ since, until, filters, pageSize, cursor, page, sort, revision: log.revision }),
      search,
    ],
    queryFn: () =>
      fetchClicks({
        sinceIso: since,
        untilIso: until,
        ...(sort ? { sort: sort.key, order: sort.dir, offset: page * pageSize } : { cursor }),
        filters,
        idSearch: search || undefined,
        limit: pageSize,
      }),
    retry: false,
    enabled: !log.error && log.ready,
    placeholderData: keepPreviousData,
  });

  const rows = log.error || !log.ready ? [] : (query.data?.rows ?? []);
  // #1148：查询/日志错误时 rows 为空，抑制误判的空态文本，让错误横幅成为唯一信号。
  const hasError = Boolean(query.error) || Boolean(log.error);
  const details = useLogDetails(
    rows,
    JSON.stringify([since, until, filters, pageSize, page, cursor, sort, search, log.revision]),
    Boolean(log.error || query.error || query.isFetching || !log.ready),
  );
  const visibleColumns = useMemo(
    () => orderedColumns(CLICK_COLUMNS, columns.order).filter((column) => visible.includes(column.key)),
    [visible, columns.order],
  );
  const visibleKeys = visibleColumns.map((column) => column.key);

  const changeColumns = (next: ClickColumnKey[]) => {
    const ordered = [...new Set(next)].filter((key) => ALL_COLUMN_KEYS.includes(key));
    const finalCols: ClickColumnKey[] = ordered.length > 0 ? ordered : ["ts"];
    columns.preserve();
    setColumnState({ source: columnSource, visible: finalCols });
    saveVisibleColumns(finalCols);
    onColsChange(finalCols);
  };
  const toggleColumn = (key: ClickColumnKey) =>
    changeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key]);

  const toggleSort = (key: ClickColumnKey) => {
    if (!CLICK_SORTABLE_KEYS.includes(key)) return; // missing 列无值，不可排序
    onSortChange(sort?.key === key ? { key, dir: sort.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" });
  };

  // #494：导出覆盖当前检索条件下的全部匹配行（跨页），不再只导出屏幕上的这一页。
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const exportCsv = async () => {
    const notify = beginCsvExport(setExportNote);
    setExporting(true);
    setExportNote(null);
    try {
      const result = await collectClicksForExport({
        sinceIso: since,
        untilIso: until,
        filters,
        idSearch: search || undefined,
        ...(sort ? { sort: sort.key, order: sort.dir } : {}),
      });
      downloadRowsCsvAndRecord(
        `clicks-log-${dateRange.kind === "preset" ? dateRange.key : "custom"}.csv`,
        result.rows,
        (rows) => clicksToCsv(rows, visibleColumns),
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
  const exportServerStream = async (format: "csv" | "html") => {
    const notify = beginCsvExport(setExportNote);
    setExporting(true);
    setExportNote(null);
    try {
      await downloadServerClicksExport(format, {
        sinceIso: since,
        untilIso: until,
        filters,
        idSearch: search || undefined,
      });
      notify(
        t("logs.export.serverDone", {
          format: format.toUpperCase(),
          defaultValue: `Server ${format.toUpperCase()} export downloaded (fixed columns, default date order; not added to export history).`,
        }),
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
    const d = query.data;
    if (query.isFetching || !d?.hasMore || !log.canAdvance || log.error || !log.ready) return;
    const nextCursor = sort
      ? undefined
      : d.nextBefore
        ? { before: d.nextBefore, beforeId: d.nextBeforeId ?? undefined }
        : undefined;
    if (!sort && !nextCursor) return;
    void qc
      .prefetchQuery({
        queryKey: [
          ...queryKeys.logs.clicks({
            since,
            until,
            filters,
            pageSize,
            cursor: sort ? cursor : nextCursor,
            page: page + 1,
            sort,
            revision: log.revision,
          }),
          search,
        ],
        queryFn: () =>
          fetchClicks({
            sinceIso: since,
            untilIso: until,
            ...(sort ? { sort: sort.key, order: sort.dir, offset: (page + 1) * pageSize } : { cursor: nextCursor }),
            filters,
            idSearch: search || undefined,
            limit: pageSize,
          }),
        staleTime: 25_000,
      })
      .catch(() => {});
  };

  const next = () => {
    const d = query.data;
    if (query.isFetching || !d?.hasMore) return;
    if (sort) {
      // #35：排序模式 = OFFSET 分页，页码即偏移，无需游标。
      log.next();
      return;
    }
    if (!d.nextBefore) return;
    const nextCursor = { before: d.nextBefore, beforeId: d.nextBeforeId ?? undefined };
    log.next(nextCursor);
  };

  const logColumns: MantineLogColumn<(typeof rows)[number]>[] = visibleColumns.map((column) => ({
    key: column.key,
    label: logColumnLabel(column.key, column.label),
    width: estimateAutoColumnWidth(column.key, column.label, rows, (row) => String(column.value(row))),
    align: ["cost", "workerMs", "botScore", "ipScore", "httpStatus", "clientTcpRtt", "clientQuicRtt"].includes(
      column.key,
    )
      ? "right"
      : "left",
    sortable: CLICK_SORTABLE_KEYS.includes(column.key),
    missing: column.missing,
    interactive: !column.missing && Boolean(logEntityForColumn(column.key)),
    render: (row) => {
      const text = String(column.value(row));
      const shown = logCellText(column.key, text);
      const entity = logEntityForColumn(column.key);
      if (!column.missing && entity) {
        const id = String((row as unknown as Record<string, unknown>)[column.key] ?? "");
        return (
          <span className="block max-w-[280px] truncate" title={text}>
            <EntityRefLink entity={entity} id={id} label={text} />
          </span>
        );
      }
      return column.missing ? (
        <span title={t("logs.column.notCollectedClick", { defaultValue: "Not collected for this click" })}>—</span>
      ) : dimensionKindForColumn(column.key) ? (
        <span className="block max-w-[280px] truncate" title={text}>
          <DimensionValue kind={dimensionKindForColumn(column.key)!} value={shown} />
        </span>
      ) : (
        <LogTextCell
          text={text}
          display={shown}
          copyable={column.key !== visibleColumns[0]?.key && isCopyableLogColumn(column.key)}
        />
      );
    },
  }));

  // Do not expose a transient empty table while an old URL is being canonicalized.
  if (!log.ready) return null;

  return (
    <section className="flex min-h-[calc(100vh-88px)] flex-col">
      <PageHeader
        title={t("pageTitle.clicksLog", "Clicks log")}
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
              columns={CLICK_COLUMNS.map((c) => ({
                key: c.key,
                label: logColumnLabel(c.key, c.label),
                missing: c.missing,
              }))}
              visible={visibleKeys}
              onToggle={toggleColumn}
              onChange={changeColumns}
              onReorder={columns.reorder}
              onReset={() => {
                setColumnState({ source: columnSource, visible: DEFAULT_CLICK_COLUMNS });
                saveVisibleColumns(DEFAULT_CLICK_COLUMNS);
                onColsChange(DEFAULT_CLICK_COLUMNS);
                columns.reset(DEFAULT_CLICK_COLUMNS);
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
          scope="clicks"
          filters={filters}
          dateRange={dateRange}
          onApply={log.apply}
          showDate={false}
        />
        <TextInput
          type="search"
          size="sm"
          aria-label={t("logs.searchClicksAria", { defaultValue: "Search clicks by ID" })}
          data-testid="clicks-search"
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
          {t("logs.clicksFailed", { message: log.error, defaultValue: `Clicks failed: ${log.error}` })}
          {log.error && (
            <Button type="button" variant="default" size="xs" className="ml-2" onClick={log.resetQuery}>
              {t("logs.resetQuery", { defaultValue: "Reset query" })}
            </Button>
          )}
        </p>
      )}

      <div className="mt-[11px] flex-1">
        <MantineLogTable
          tableId="click-table"
          columns={logColumns}
          rows={rows}
          getKey={(row) => row.clickId}
          order={columns.order}
          widths={widths}
          onOrderChange={columns.reorder}
          onWidthsChange={setWidths}
          sort={sort}
          onSort={(key) => toggleSort(key as ClickColumnKey)}
          onRowClick={(event, row) => details.onRowClick(event, row)}
          firstColumnDetail={{
            open: details.open,
            disabled: Boolean(query.error || query.isFetching),
            label: (row) =>
              t("logs.viewClickDetails", {
                id: row.clickId,
                defaultValue: "View click details " + row.clickId,
              }),
          }}
          loading={query.isFetching}
          emptyText={
            query.isLoading || query.isFetching
              ? t("logs.empty.loading", { defaultValue: "Loading…" })
              : hasError
                ? ""
                : search || filters.length > 0
                  ? t("logs.empty.noClicksMatch", { defaultValue: "No clicks match the current query" })
                  : t("logs.empty.noClicks", { defaultValue: "No clicks" })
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
        hasNext={!query.isFetching && log.canAdvance && !log.error && log.ready && Boolean(query.data?.hasMore)}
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
        exportExtra={
          <Group gap={4}>
            <Button
              variant="subtle"
              size="xs"
              data-testid="export-server-csv"
              title={t("logs.export.serverHint", {
                defaultValue:
                  "Every matching click with fixed server columns and default date order; not added to export history.",
              })}
              disabled={rows.length === 0 || exporting || query.isFetching || Boolean(query.error)}
              onClick={() => void exportServerStream("csv")}
            >
              {t("logs.export.serverCsv", { defaultValue: "Server CSV (100k)" })}
            </Button>
            <Button
              variant="subtle"
              size="xs"
              data-testid="export-server-html"
              title={t("logs.export.serverHint", {
                defaultValue:
                  "Every matching click with fixed server columns and default date order; not added to export history.",
              })}
              disabled={rows.length === 0 || exporting || query.isFetching || Boolean(query.error)}
              onClick={() => void exportServerStream("html")}
            >
              {t("logs.export.serverHtml", { defaultValue: "Server HTML" })}
            </Button>
          </Group>
        }
      />

      {exportNote && (
        <p role="status" data-testid="export-note" className="mt-2 text-xs text-[var(--tc-text-muted)]">
          {exportNote}
        </p>
      )}

      {filtersOpen && (
        <FilterDialog
          scope="clicks"
          value={filters}
          dateRange={dateRange}
          onApply={log.apply}
          onClose={() => setFiltersOpen(false)}
        />
      )}
      {details.selected && (
        <LogRecordDetails
          title={t("logs.clickDetailsTitle", { defaultValue: "Click details" })}
          fields={clickDetails(details.selected).map((field) => ({
            ...field,
            label: logColumnLabel(field.key, field.label),
          }))}
          onClose={details.close}
        />
      )}
    </section>
  );
}
