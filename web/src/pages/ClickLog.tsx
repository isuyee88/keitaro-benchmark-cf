import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";

import ColumnPicker from "../components/ColumnPicker";
import LogRecordDetails from "../components/LogRecordDetails";
import { clickDetails } from "../lib/log-details";
import { useLogDetails } from "../lib/use-log-details";
import DimensionValue from "../components/DimensionValue";
import { dimensionKindForColumn } from "../lib/dimension-visuals";
import { useLogQuery } from "../lib/use-log-query";
import { orderedColumns } from "../lib/column-order";
import { useColumnReorder } from "../lib/use-column-reorder";
import { useTableColumnOrder } from "../lib/use-table-column-order";
import DragHandle from "../components/DragHandle";
import FilterDialog from "../components/FilterDialog";
import MantinePager from "../components/MantinePager";
import TcMantineProvider from "../components/TcMantineProvider";
import { Icon } from "../components/icons";
import { downloadCsvAndRecord } from "../lib/exports";
import { collectClicksForExport, exportNote as logExportNote, fitCsvToByteLimit } from "../lib/log-export";
import { useDisplayCurrency } from "../lib/display-currency";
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

export default function ClickLog() {
  const [params, setParams] = useSearchParams();
  // #141 余项：排序入 URL——刷新/分享/后退恢复；白名单校验失败回落默认排序（表示层状态 fail-open）。
  // parse 返回的 key 是 string，此处用 CLICK_SORTABLE_KEYS 的字面量类型收窄（白名单本身即 ClickColumnKey 子集）。
  const parsed = parseLogSortParams(params, CLICK_SORTABLE_KEYS);
  const sort: ClickLogSort =
    parsed && (CLICK_SORTABLE_KEYS as readonly string[]).includes(parsed.key)
      ? { key: parsed.key as ClickColumnKey, dir: parsed.dir }
      : null;
  const onSortChange = (next: ClickLogSort) => {
    // key={search} 的视图重挂载自动重置分页/游标（与筛选应用同一机制），无需再手动 resetPage。
    setParams(appendLogSortParams(new URLSearchParams(params), next));
  };
  // #170：可见列随 params 进 URL。key 变化会重挂载视图，故初值读 URL cols，本地存储作后备。
  const urlCols = parseVisibleColsParam(params, ALL_COLUMN_KEYS);
  const onColsChange = (cols: string[] | null) => {
    setParams(appendVisibleColsParams(new URLSearchParams(params), cols));
  };
  return (
    <ClickLogView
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
  const log = useLogQuery<ClickCursor>("clicks");
  const { filters, dateRange, pageSize, page, cursor, since, until } = log;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visible, setVisible] = useState<ClickColumnKey[]>(() => {
    const fromUrl = urlCols;
    return fromUrl ? (fromUrl as ClickColumnKey[]) : loadVisibleColumns();
  });
  const columns = useTableColumnOrder("click-table", ALL_COLUMN_KEYS, visible);

  const query = useQuery({
    // #35：sort 属于请求契约的一部分——变化必须换缓存键并重置分页（游标只对旧排序有效）。
    queryKey: ["clicks", since, until, filters, pageSize, cursor, page, sort, log.revision],
    queryFn: () =>
      fetchClicks({
        sinceIso: since,
        untilIso: until,
        ...(sort ? { sort: sort.key, order: sort.dir, offset: page * pageSize } : { cursor }),
        filters,
        limit: pageSize,
      }),
    retry: false,
    enabled: !log.error && log.ready,
  });

  const rows = log.error || !log.ready ? [] : (query.data?.rows ?? []);
  const details = useLogDetails(
    rows,
    JSON.stringify([since, until, filters, pageSize, page, cursor, sort, log.revision]),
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
    setVisible(finalCols);
    saveVisibleColumns(finalCols);
    onColsChange(finalCols);
  };
  const toggleColumn = (key: ClickColumnKey) =>
    changeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key]);
  const reorder = useColumnReorder(visibleKeys, columns.reorder);

  const toggleSort = (key: ClickColumnKey) => {
    if (!CLICK_SORTABLE_KEYS.includes(key)) return; // missing 列无值，不可排序
    onSortChange(sort?.key === key ? { key, dir: sort.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" });
    log.resetPage();
  };

  // #494：导出覆盖当前检索条件下的全部匹配行（跨页），不再只导出屏幕上的这一页。
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const exportCsv = async () => {
    setExporting(true);
    setExportNote(null);
    try {
      const result = await collectClicksForExport({
        sinceIso: since,
        untilIso: until,
        filters,
        ...(sort ? { sort: sort.key, order: sort.dir } : {}),
      });
      // 行数上限之外再按服务端 2 MB 内容上限裁剪：裁掉的行不能算进"已导出"。
      const fitted = fitCsvToByteLimit(result.rows, (rows) => clicksToCsv(rows, visibleColumns));
      downloadCsvAndRecord(`clicks-log-${dateRange.kind === "preset" ? dateRange.key : "custom"}.csv`, fitted.csv, {
        onRecordError: (error) =>
          setExportNote((current) =>
            [current, `Export history record failed: ${error.message}`].filter(Boolean).join(" "),
          ),
      });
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
    if (!d?.hasMore) return;
    if (sort) {
      // #35：排序模式 = OFFSET 分页，页码即偏移，无需游标。
      log.next();
      return;
    }
    if (!d.nextBefore) return;
    const nextCursor = { before: d.nextBefore, beforeId: d.nextBeforeId ?? undefined };
    log.next(nextCursor);
  };

  return (
    <TcMantineProvider>
      <section>
      <h1 className="page-title">Clicks log</h1>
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
            columns={CLICK_COLUMNS.map((c) => ({ key: c.key, label: c.label, missing: c.missing }))}
            visible={visibleKeys}
            onToggle={toggleColumn}
            onChange={changeColumns}
            onReorder={columns.reorder}
            onReset={() => {
              setVisible(DEFAULT_CLICK_COLUMNS);
              saveVisibleColumns(DEFAULT_CLICK_COLUMNS);
              onColsChange(null);
              columns.reset(DEFAULT_CLICK_COLUMNS);
            }}
          />
        </div>
      </div>

      {(log.error || query.error) && (
        <p className="mt-3 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]">
          Clicks failed: {log.error ?? (query.error as Error).message}
          {log.error && (
            <button type="button" className="tc-btn ml-2" onClick={log.resetQuery}>
              Reset query
            </button>
          )}
        </p>
      )}

      <div className="mt-[11px] overflow-x-auto" data-testid="click-table">
        <table className="tc-table">
          <thead>
            <tr data-column-order-group>
              {visibleColumns.map((c) => {
                const sortable = CLICK_SORTABLE_KEYS.includes(c.key);
                return (
                  <th
                    key={c.key}
                    aria-label={c.label}
                    {...reorder.headerProps(c.key)}
                    className={reorder.over === c.key ? "tc-th-drop" : ""}
                  >
                    <span className="inline-flex items-center gap-1">
                      {sortable ? (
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
                        // missing 列未采集、无值可排，退化为纯表头。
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
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.clickId} className="cursor-pointer" onClick={(event) => details.onRowClick(event, r)}>
                {visibleColumns.map((c, index) => {
                  const content = c.missing ? (
                    <span title="Not collected for this click">—</span>
                  ) : dimensionKindForColumn(c.key) ? (
                    <DimensionValue kind={dimensionKindForColumn(c.key)!} value={c.value(r)} />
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
                          aria-label={"View click details " + r.clickId}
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
                  {query.isLoading || query.isFetching ? "Loading…" : "No clicks"}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <MantinePager
        pageSize={pageSize}
        onPageSize={log.setPageSize}
        from={rows.length === 0 ? 0 : page * pageSize + 1}
        to={page * pageSize + rows.length}
        hasPrev={page > 0}
        hasNext={!log.error && log.ready && Boolean(query.data?.hasMore)}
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
          scope="clicks"
          value={filters}
          dateRange={dateRange}
          onApply={log.apply}
          onClose={() => setFiltersOpen(false)}
        />
      )}
      {details.selected && (
        <LogRecordDetails title="Click details" fields={clickDetails(details.selected)} onClose={details.close} />
      )}
      </section>
    </TcMantineProvider>
  );
}
