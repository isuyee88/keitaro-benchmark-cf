import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import ColumnPicker from "../components/ColumnPicker";
import DragHandle from "../components/DragHandle";
import Modal from "../components/Modal";
import Pagination from "../components/Pagination";
import { Icon } from "../components/icons";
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
import { RANGES, rangeHours, sinceFromHours } from "../lib/report";

interface Filters {
  range: string;
  campaignId: string;
  offerId: string;
  conversionId: string;
  status: string;
}

const EMPTY_FILTERS: Filters = { range: "7d", campaignId: "", offerId: "", conversionId: "", status: "" };

export default function ConversionLog() {
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visible, setVisible] = useState<ConversionColumnKey[]>(() => loadConversionColumns());
  const [pageSize, setPageSize] = useState(50);
  const [page, setPage] = useState(0);
  const [cursors, setCursors] = useState<Array<ConversionCursor | undefined>>([undefined]);

  const since = useMemo(() => sinceFromHours(rangeHours(filters.range)), [filters.range]);
  const cursor = cursors[page];

  const query = useQuery({
    queryKey: ["conversions", since, filters, pageSize, cursor, page],
    queryFn: () =>
      fetchConversions({
        sinceIso: since,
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
  const visibleColumns = useMemo(
    () => CONVERSION_COLUMNS.filter((c) => visible.includes(c.key)),
    [visible]
  );

  const toggleColumn = (key: ConversionColumnKey) => {
    const next = visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key];
    const ordered = ALL_CONVERSION_COLUMN_KEYS.filter((k) => next.includes(k));
    const finalCols: ConversionColumnKey[] = ordered.length > 0 ? ordered : ["createdAt"];
    setVisible(finalCols);
    saveConversionColumns(finalCols);
  };

  const exportCsv = () => {
    const csv = conversionsToCsv(rows, visibleColumns);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `conversions-log-${filters.range}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const applyFilters = () => {
    setFilters({ ...draft });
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
          <button
            type="button"
            aria-label="刷新"
            className="tc-btn tc-icon-btn"
            onClick={() => void query.refetch()}
          >
            <Icon name="refresh" width={18} height={18} className="text-[#9E9E9E]" />
          </button>
          <ColumnPicker
            columns={CONVERSION_COLUMNS.map((c) => ({ key: c.key, label: c.label, missing: c.missing }))}
            visible={visible}
            onToggle={toggleColumn}
            onReset={() => {
              setVisible(DEFAULT_CONVERSION_COLUMNS);
              saveConversionColumns(DEFAULT_CONVERSION_COLUMNS);
            }}
          />
        </div>
      </div>

      {query.error && (
        <p className="mt-3 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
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
                  <td key={c.key} className={c.missing ? "text-[#BDBDBD]" : ""}>
                    {c.missing ? <span title="Not stored yet (F5/F7)">—</span> : String(c.value(r))}
                  </td>
                ))}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={visibleColumns.length} className="h-[480px] text-center align-middle text-[#9E9E9E]">
                  {query.isLoading || query.isFetching ? "Loading…" : "No conversions"}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        pageSize={pageSize}
        pageSizeOptions={[25, 50, 100]}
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
                <span className="text-[#6D7174]">{label}</span>
                {key === "range" ? (
                  <select
                    aria-label={label}
                    className="tc-select mt-1 w-full"
                    value={draft.range}
                    onChange={(e) => setDraft((d) => ({ ...d, range: e.target.value }))}
                  >
                    {RANGES.map((r) => (
                      <option key={r.key} value={r.key}>
                        {r.label}
                      </option>
                    ))}
                  </select>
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
              <span className="text-[#6D7174]">Status</span>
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
            <button type="button" className="tc-btn" onClick={() => setDraft(EMPTY_FILTERS)}>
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
