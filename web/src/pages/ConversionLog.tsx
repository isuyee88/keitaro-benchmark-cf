import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import ColumnPicker from "../components/ColumnPicker";
import DateRange, { rangeSinceIso, rangeUntilIso, type DateRangeValue } from "../components/DateRange";
import DragHandle from "../components/DragHandle";
import Modal from "../components/Modal";
import Pagination from "../components/Pagination";
import { Icon } from "../components/icons";
import { downloadCsvAndRecord } from "../lib/exports";
import {
  ALL_CONVERSION_COLUMN_KEYS,
  CONVERSION_COLUMNS,
  DEFAULT_CONVERSION_COLUMNS,
  conversionsToCsv,
  fetchConversions,
  loadConversionColumns,
  saveConversionColumns,
  type ConversionColumnKey,
  type ConversionCursor,
} from "../lib/conversions";
import { RANGES, presetRange } from "../lib/report";

interface Filters {
  range: string;
  campaignId: string;
  offerId: string;
  conversionId: string;
  status: string;
}

// #41：默认值与 Clicks log 对齐（range 24h / 每页 25 / 选项 25·100，参考基线为 25/100）。
const EMPTY_FILTERS: Filters = { range: "24h", campaignId: "", offerId: "", conversionId: "", status: "" };

export default function ConversionLog() {
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visible, setVisible] = useState<ConversionColumnKey[]>(() => loadConversionColumns());
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);
  const [cursors, setCursors] = useState<Array<ConversionCursor | undefined>>([undefined]);

  // #53：Filters 弹窗内 Date range 走统一 DateRange 组件（8 预设 + 手选起止）。
  // draft 弹窗值与 filters 应用值分离——dateRange/draft.dateRange 弹窗态、filters.dateRange 应用态。
  const [draftDateRange, setDraftDateRange] = useState<DateRangeValue>({ kind: "preset", key: presetRange("24h")! });
  const [dateRange, setDateRange] = useState<DateRangeValue>({
    kind: "preset",
    key: presetRange(filters.range) ?? "24h",
  });
  const [draftDateOpen, setDraftDateOpen] = useState(false);

  const since = useMemo(() => rangeSinceIso(dateRange), [dateRange]);
  const until = useMemo(() => rangeUntilIso(dateRange), [dateRange]);
  const cursor = cursors[page];

  const query = useQuery({
    queryKey: ["conversions", since, until, filters, pageSize, cursor, page],
    queryFn: () =>
      fetchConversions({
        sinceIso: since,
        untilIso: until,
        cursor,
        campaignId: filters.campaignId || undefined,
        offerId: filters.offerId || undefined,
        conversionId: filters.conversionId || undefined,
        status: filters.status || undefined,
        limit: pageSize,
      }),
    retry: false,
  });

  const rows = query.data?.rows ?? [];
  const visibleColumns = useMemo(() => CONVERSION_COLUMNS.filter((c) => visible.includes(c.key)), [visible]);

  const changeColumns = (next: ConversionColumnKey[]) => {
    const ordered = ALL_CONVERSION_COLUMN_KEYS.filter((k) => next.includes(k));
    const finalCols: ConversionColumnKey[] = ordered.length > 0 ? ordered : ["createdAt"];
    setVisible(finalCols);
    saveConversionColumns(finalCols);
  };
  const toggleColumn = (key: ConversionColumnKey) =>
    changeColumns(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key]);

  const exportCsv = () => {
    downloadCsvAndRecord(`conversions-log-${filters.range}.csv`, conversionsToCsv(rows, visibleColumns));
  };

  const applyFilters = () => {
    setFilters({ ...draft });
    setDateRange(draftDateRange);
    setPage(0);
    setCursors([undefined]);
    setFiltersOpen(false);
  };

  const next = () => {
    const d = query.data;
    if (!d?.nextBefore) return;
    const nextCursor = { before: d.nextBefore, beforeId: d.nextBeforeId ?? undefined };
    setCursors((cur) => {
      const copy = [...cur];
      copy[page + 1] = nextCursor;
      return copy;
    });
    setPage((p) => p + 1);
  };

  return (
    <section>
      <h1 className="page-title">Conversions log</h1>

      <div className="mt-[24px] flex items-center">
        <button type="button" className="tc-btn" onClick={() => setFiltersOpen(true)} data-testid="filters">
          Filters
        </button>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" aria-label="刷新" className="tc-btn tc-icon-btn" onClick={() => void query.refetch()}>
            <Icon name="refresh" width={18} height={18} className="text-[var(--tc-text-muted)]" />
          </button>
          <ColumnPicker
            columns={CONVERSION_COLUMNS.map((c) => ({ key: c.key, label: c.label, missing: c.missing }))}
            visible={visible}
            onToggle={toggleColumn}
            onChange={changeColumns}
            onReset={() => {
              setVisible(DEFAULT_CONVERSION_COLUMNS);
              saveConversionColumns(DEFAULT_CONVERSION_COLUMNS);
            }}
          />
        </div>
      </div>

      {query.error && (
        <p className="mt-3 rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-3 text-sm text-[var(--tc-neg)]">
          Conversions failed: {(query.error as Error).message}
        </p>
      )}

      <div className="mt-[11px] overflow-x-auto" data-testid="conversion-table">
        <table className="tc-table">
          <thead>
            <tr>
              {visibleColumns.map((c) => (
                <th key={c.key}>
                  <span className="inline-flex items-center gap-1">
                    {c.label}
                    <DragHandle />
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.conversionId}>
                {visibleColumns.map((c) => (
                  <td key={c.key} className={c.missing ? "text-[var(--tc-text-faint)]" : ""}>
                    {c.missing ? <span title="Not stored yet (F5/F7)">—</span> : String(c.value(r))}
                  </td>
                ))}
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
        onPageSize={(n) => {
          setPageSize(n);
          setPage(0);
          setCursors([undefined]);
        }}
        from={rows.length === 0 ? 0 : page * pageSize + 1}
        to={page * pageSize + rows.length}
        hasPrev={page > 0}
        hasNext={Boolean(query.data?.nextBefore)}
        onPrev={() => setPage((p) => Math.max(0, p - 1))}
        onNext={next}
        onExport={exportCsv}
        exportDisabled={rows.length === 0}
      />

      {filtersOpen && (
        <Modal title="Filters" onClose={() => setFiltersOpen(false)}>
          <div className="grid grid-cols-2 gap-4">
            {(
              [
                ["range", "Date range"],
                ["campaignId", "Campaign ID"],
                ["offerId", "Offer ID"],
                ["conversionId", "Conversion ID"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="block text-sm">
                <span className="text-[var(--tc-muted)]">{label}</span>
                {key === "range" ? (
                  // #53：统一 DateRange 组件（8 预设 + 手选起止）；aria-label 保持 e2e 锚点。
                  <div className="relative mt-1">
                    <button
                      type="button"
                      aria-label={label}
                      className="tc-select flex h-[36px] w-full items-center justify-between px-3 text-left"
                      aria-expanded={draftDateOpen}
                      onClick={() => setDraftDateOpen((v) => !v)}
                    >
                      <span className="truncate">
                        {draftDateRange.kind === "custom"
                          ? `${draftDateRange.range.sinceIso.slice(0, 10)} → ${draftDateRange.range.untilIso.slice(0, 10)}`
                          : (RANGES.find((r) => r.key === draftDateRange.key)?.label ?? "Today")}
                      </span>
                      <Icon name="chevron" width={14} height={14} className="text-[var(--tc-muted)]" />
                    </button>
                    {draftDateOpen && (
                      <DateRange
                        ariaLabel={label}
                        value={draftDateRange}
                        onChange={(v) => setDraftDateRange(v)}
                        onClose={() => setDraftDateOpen(false)}
                      />
                    )}
                  </div>
                ) : (
                  <input
                    aria-label={label}
                    className="tc-input mt-1 w-full"
                    value={draft[key]}
                    onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
                  />
                )}
              </label>
            ))}
            <label className="block text-sm">
              <span className="text-[var(--tc-muted)]">Status</span>
              <select
                aria-label="Status"
                className="tc-select mt-1 w-full"
                value={draft.status}
                onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
              >
                <option value="">All</option>
                <option value="approved">Approved (bucket)</option>
                <option value="rejected">Rejected (bucket)</option>
                <option value="sale">Sale</option>
                <option value="lead">Lead</option>
                <option value="registration">Registration</option>
                <option value="deposit">Deposit</option>
                <option value="trash">Trash</option>
                <option value="custom">Custom</option>
              </select>
            </label>
          </div>
          <div className="mt-6 flex justify-end gap-2">
            <button
              type="button"
              className="tc-btn"
              onClick={() => {
                setDraft(EMPTY_FILTERS);
                setDraftDateRange({ kind: "preset", key: presetRange("24h")! });
              }}
            >
              Reset filters
            </button>
            <button type="button" className="tc-btn" onClick={() => setFiltersOpen(false)}>
              Cancel
            </button>
            <button type="button" className="tc-btn tc-btn-primary" onClick={applyFilters}>
              Apply
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
