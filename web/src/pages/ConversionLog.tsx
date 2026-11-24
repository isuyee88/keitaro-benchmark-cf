import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";

import ColumnPicker from "../components/ColumnPicker";
import LogRecordDetails from "../components/LogRecordDetails";
import { conversionDetails } from "../lib/log-details";
import { useLogDetails } from "../lib/use-log-details";
import { useLogQuery } from "../lib/use-log-query";
import { orderedColumns } from "../lib/column-order";
import { useColumnReorder } from "../lib/use-column-reorder";
import { useTableColumnOrder } from "../lib/use-table-column-order";
import DragHandle from "../components/DragHandle";
import FilterDialog from "../components/FilterDialog";
import Pagination from "../components/Pagination";
import { Icon } from "../components/icons";
import { downloadCsvAndRecord } from "../lib/exports";
import { collectConversionsForExport, exportNote as logExportNote, fitCsvToByteLimit } from "../lib/log-export";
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

export default function ConversionLog() {
  const [params, setParams] = useSearchParams();
  // #141-B：排序入 URL（与 ClickLog 同一契约）——刷新/分享/后退恢复；白名单外回落默认排序。
  const parsed = parseLogSortParams(params, CONVERSION_SORTABLE_KEYS);
  const sort: ConversionLogSort =
    parsed && (CONVERSION_SORTABLE_KEYS as readonly string[]).includes(parsed.key)
      ? { key: parsed.key as ConversionColumnKey, dir: parsed.dir }
      : null;
  const onSortChange = (next: ConversionLogSort) => {
    // key={search} 的视图重挂载自动重置分页/游标（与筛选应用同一机制）。
    setParams(appendLogSortParams(new URLSearchParams(params), next));
  };
  const urlCols = parseVisibleColsParam(params, ALL_CONVERSION_COLUMN_KEYS);
  const onColsChange = (cols: string[] | null) => {
    setParams(appendVisibleColsParams(new URLSearchParams(params), cols));
  };
  return (
    <ConversionLogView
      /* #447：列选择也写进 URL，若把它计入重挂载 key，每次勾选都会重挂载整个视图、
         列选择面板随即关闭（用户刚点的选择看不见）。分页/游标只需在筛选与排序变化时重置。 */
      key={(() => {
        const k = new URLSearchParams(params);
        k.delete("cols");
        return k.toString();
      })()}
      sort={sort}
      onSortChange={onSortChange}
      urlCols={urlCols}
      onColsChange={onColsChange}
    />
  );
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
  const log = useLogQuery<ConversionCursor & { contextSnapshotIso?: string }>("conversions");
  const { filters, dateRange, pageSize, page, cursor, since, until } = log;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visible, setVisible] = useState<ConversionColumnKey[]>(() => {
    const fromUrl = urlCols;
    return fromUrl ? (fromUrl as ConversionColumnKey[]) : loadConversionColumns();
  });
  const columns = useTableColumnOrder("conversion-table", ALL_CONVERSION_COLUMN_KEYS, visible);
  const associationKey = JSON.stringify([since, until, filters, pageSize, sort, log.revision]);
  const association = useRef<{ key: string; snapshot?: string }>({ key: associationKey });

  const query = useQuery({
    // #141-B：sort 属请求契约——变化换缓存键并重置分页（游标只对默认 created_at 排序有效）。
    queryKey: ["conversions", since, until, filters, pageSize, cursor, page, sort, log.revision],
    queryFn: async () => {
      if (association.current.key !== associationKey) association.current = { key: associationKey };
      const contextSnapshotIso = cursor?.contextSnapshotIso ?? association.current.snapshot;
      const result = await fetchConversions({
        sinceIso: since,
        untilIso: until,
        ...(sort
          ? { sort: conversionSortKey(sort.key) ?? undefined, order: sort.dir, offset: page * pageSize }
          : { cursor }),
        filters,
        limit: pageSize,
        contextSnapshotIso,
      });
      if (association.current.key === associationKey) {
        association.current = { key: associationKey, snapshot: contextSnapshotIso ?? result.contextSnapshotIso };
      }
      return result;
    },
    retry: false,
    enabled: !log.error && log.ready,
  });

  const rows = log.error || !log.ready ? [] : (query.data?.rows ?? []);
  const details = useLogDetails(
    rows,
    JSON.stringify([since, until, filters, pageSize, page, cursor, log.revision]),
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
    setVisible(finalCols);
    saveConversionColumns(finalCols);
    onColsChange(finalCols);
  };
  const toggleColumn = (key: ConversionColumnKey) =>
    changeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key]);
  const reorder = useColumnReorder(visibleKeys, columns.reorder);

  // #494：导出覆盖当前检索条件下的全部匹配行（跨页），不再只导出屏幕上的这一页。
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const exportCsv = async () => {
    setExporting(true);
    setExportNote(null);
    try {
      const result = await collectConversionsForExport({
        sinceIso: since,
        untilIso: until,
        filters,
        // UI 列键与服务端白名单不同名（unique→isUnique、status→conversionType）；
        // 必须与页面查询走同一映射，否则 unique 导出 400、status 导出顺序与屏幕不一致。
        ...(sort ? { sort: conversionSortKey(sort.key) ?? undefined, order: sort.dir } : {}),
      });
      // 行数上限之外再按服务端 2 MB 内容上限裁剪：裁掉的行不能算进"已导出"。
      const fitted = fitCsvToByteLimit(result.rows, (rows) => conversionsToCsv(rows, visibleColumns));
      downloadCsvAndRecord(
        `conversions-log-${dateRange.kind === "preset" ? dateRange.key : "custom"}.csv`,
        fitted.csv,
        {
          onRecordError: (error) =>
            setExportNote((current) =>
              [current, `Export history record failed: ${error.message}`].filter(Boolean).join(" "),
            ),
        },
      );
      const note = logExportNote({ rows: fitted.rows, truncated: result.truncated || fitted.trimmed });
      setExportNote((current) => [current, note].filter(Boolean).join(" "));
    } catch (e) {
      setExportNote(`Export failed: ${(e as Error).message}`);
    } finally {
      setExporting(false);
    }
  };

  const next = () => {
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
      contextSnapshotIso: d.contextSnapshotIso,
    };
    log.next(nextCursor);
  };

  // #141-B：仅白名单列可排序（missing 列无值不可排，派生诊断列不在服务端白名单）。
  const toggleSort = (key: ConversionColumnKey) => {
    if (!CONVERSION_SORTABLE_KEYS.includes(key)) return;
    onSortChange(sort?.key === key ? { key, dir: sort.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" });
  };

  return (
    <section>
      <h1 className="page-title">Conversions log</h1>
      <p className="mt-2 text-xs text-[var(--tc-text-muted)]">Times are UTC. Open a record to view details.</p>

      <div className="mt-[24px] flex items-center">
        <button type="button" className="tc-btn" onClick={() => setFiltersOpen(true)} data-testid="filters">
          Filters{filters.length > 0 ? ` (${filters.length})` : ""}
        </button>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" aria-label="刷新" className="tc-btn tc-icon-btn" onClick={log.refresh}>
            <Icon name="refresh" width={18} height={18} className="text-[var(--tc-text-muted)]" />
          </button>
          <ColumnPicker
            columns={CONVERSION_COLUMNS.map((c) => ({ key: c.key, label: c.label, missing: c.missing }))}
            visible={visibleKeys}
            onToggle={toggleColumn}
            onChange={changeColumns}
            onReorder={columns.reorder}
            onReset={() => {
              setVisible(DEFAULT_CONVERSION_COLUMNS);
              saveConversionColumns(DEFAULT_CONVERSION_COLUMNS);
              onColsChange(null);
              columns.reset(DEFAULT_CONVERSION_COLUMNS);
            }}
          />
        </div>
      </div>

      {(log.error || query.error) && (
        <p className="mt-3 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]">
          Conversions failed: {log.error ?? (query.error as Error).message}
          {log.error && (
            <button type="button" className="tc-btn ml-2" onClick={log.resetQuery}>
              Reset query
            </button>
          )}
        </p>
      )}

      <div className="mt-[11px] overflow-x-auto" data-testid="conversion-table">
        <table className="tc-table">
          <thead>
            <tr data-column-order-group>
              {visibleColumns.map((c) => (
                <th
                  key={c.key}
                  aria-label={c.label}
                  {...reorder.headerProps(c.key)}
                  className={reorder.over === c.key ? "tc-th-drop" : ""}
                >
                  <span className="inline-flex items-center gap-1">
                    {CONVERSION_SORTABLE_KEYS.includes(c.key) ? (
                      <button
                        type="button"
                        aria-label={`按 ${c.label} 排序`}
                        className="inline-flex items-center gap-1"
                        onClick={() => toggleSort(c.key)}
                      >
                        {c.label}
                        {sort?.key === c.key ? (
                          <span className="text-[9px] text-[var(--tc-muted)]" aria-hidden="true">
                            {sort.dir === "asc" ? "▲" : "▼"}
                          </span>
                        ) : null}
                      </button>
                    ) : (
                      // missing/派生列无服务端排序白名单键，退化为纯表头。
                      <span className="inline-flex items-center gap-1">{c.label}</span>
                    )}
                    <button
                      type="button"
                      className="tc-drag-handle"
                      aria-label={`调整列序 ${c.label}`}
                      title="Drag header to reorder; Alt+← / Alt+→"
                      {...reorder.handleProps(c.key)}
                    >
                      <DragHandle />
                    </button>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.conversionId} className="cursor-pointer" onClick={(event) => details.onRowClick(event, r)}>
                {visibleColumns.map((c, index) => {
                  const content = c.missing ? (
                    <span title="Not stored for this conversion">—</span>
                  ) : (
                    String(c.value(r))
                  );
                  return (
                    <td key={c.key} className={c.missing ? "text-[var(--tc-text-faint)]" : ""}>
                      {index === 0 ? (
                        <button
                          type="button"
                          data-log-detail
                          className="tc-link"
                          aria-label={"View conversion details " + r.conversionId}
                          disabled={Boolean(query.error || query.isFetching)}
                          onClick={() => details.open(r)}
                        >
                          {content}
                        </button>
                      ) : (
                        content
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={visibleColumns.length}
                  className="h-[480px] text-center align-middle text-[var(--tc-text-muted)]"
                >
                  {query.isLoading || query.isFetching ? "Loading…" : "No conversions"}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        pageSize={pageSize}
        onPageSize={log.setPageSize}
        from={rows.length === 0 ? 0 : page * pageSize + 1}
        to={page * pageSize + rows.length}
        hasPrev={page > 0}
        hasNext={!log.error && log.ready && Boolean(query.data?.nextBefore)}
        onPrev={log.previous}
        onNext={next}
        onExport={exportCsv}
        exportLabel={exporting ? "Exporting…" : "Export matching rows"}
        exportDisabled={rows.length === 0 || exporting}
      />

      {exportNote && (
        <p role="status" data-testid="export-note" className="mt-2 text-xs text-[var(--tc-text-muted)]">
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
          title="Conversion details"
          fields={conversionDetails(details.selected)}
          onClose={details.close}
        />
      )}
    </section>
  );
}
