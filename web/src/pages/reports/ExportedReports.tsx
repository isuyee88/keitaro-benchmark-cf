// ExportedReports.tsx —— Reports → Exported reports（F7 #34）。
// 列出已导出报表（名称/格式/日期/大小），支持重下载与删除；空态有提示。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QueryErrorNotice from "../../components/QueryErrorNotice";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { DataTable, type DataTableColumn } from "mantine-datatable";
import "mantine-datatable/styles.layer.css";

import ConfirmDialog from "../../components/ConfirmDialog";

import MantinePager from "../../components/MantinePager";
import TcMantineProvider from "../../components/TcMantineProvider";

import { Icon } from "../../components/icons";
import { deleteExport, fetchExportContent, formatBytes, listExportsPage, type ExportRecord } from "../../lib/exports";

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export default function ExportedReports() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const rawPage = Number(params.get("page") ?? 1);
  const pageSize = [25, 100, 200].includes(Number(params.get("size"))) ? Number(params.get("size")) : 25;
  const page = Number.isSafeInteger(rawPage) && rawPage >= 1 && Number.isSafeInteger(rawPage * pageSize) ? rawPage : 1;
  const search = params.get("q") ?? "";
  const rawSnapshot = params.get("snapshot");
  const snapshotId =
    rawSnapshot !== null && /^\d+$/.test(rawSnapshot) && Number.isSafeInteger(Number(rawSnapshot))
      ? Number(rawSnapshot)
      : undefined;
  const offset = (page - 1) * pageSize;
  const queryKey = ["exports", "history", snapshotId, pageSize, page, search] as const;
  const change = useCallback(
    (patch: Record<string, string | null>, replace = false) => {
      const next = new URLSearchParams(params);
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) next.delete(key);
        else next.set(key, value);
      }
      setParams(next, { replace });
    },
    [params, setParams],
  );
  const q = useQuery({
    queryKey,
    queryFn: ({ signal }) => listExportsPage({ limit: pageSize, offset, search, snapshotId, signal }),
    retry: false,
    staleTime: 30_000,
    // An unbound query captures a fresh window on entry; only snapshot keys are reusable.
    gcTime: snapshotId === undefined ? 0 : undefined,
  });

  useEffect(() => {
    if (!q.data) return;
    const lastPage = Math.max(1, Math.ceil(q.data.total / pageSize));
    if (page > lastPage) {
      const bound = q.data.snapshotId ?? snapshotId;
      change({ page: String(lastPage), snapshot: bound === undefined ? null : String(bound) }, true);
    } else if (snapshotId === undefined && q.data.snapshotId !== undefined) {
      // Seed the identical frozen key so capturing the window does not issue a duplicate read.
      qc.setQueryData(["exports", "history", q.data.snapshotId, pageSize, page, search], q.data);
      change({ snapshot: String(q.data.snapshotId) }, true);
    }
  }, [q.data, page, pageSize, search, snapshotId, qc, change]);

  const [pendingDelete, setPendingDelete] = useState<ExportRecord | null>(null);
  const del = useMutation({
    mutationFn: (id: string) => deleteExport(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["exports"] }),
  });

  const download = useMutation({
    mutationFn: async (row: ExportRecord) => {
      const content = await fetchExportContent(row.id);
      // 与导出侧一致：BOM + CRLF，保证 Excel 中文不乱码、跨平台换行稳定。
      const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = row.file_name;
      a.click();
      URL.revokeObjectURL(url);
    },
  });

  const rows = q.data?.rows ?? [];
  const columns: DataTableColumn<ExportRecord>[] = [
    {
      accessor: "file_name",
      title: "File name",
      render: (row) => <span className="font-medium break-all">{row.file_name}</span>,
    },
    {
      accessor: "format",
      title: "Format",
      width: 110,
      render: (row) => (
        <span className="rounded bg-[var(--tc-active)] px-1.5 py-0.5 text-xs uppercase text-[var(--tc-muted)]">
          {row.format}
        </span>
      ),
    },
    { accessor: "size_bytes", title: "Size", width: 110, render: (row) => formatBytes(row.size_bytes) },
    { accessor: "created_at", title: "Created at", width: 220, render: (row) => when(row.created_at) },
    {
      accessor: "actions",
      title: "Actions",
      width: 190,
      textAlign: "right",
      render: (row) => (
        <>
          <button
            type="button"
            className="tc-link mr-4"
            data-testid={`exports-download-${row.id}`}
            disabled={download.isPending}
            onClick={() => download.mutate(row)}
          >
            {download.isPending ? "Downloading…" : "Download"}
          </button>
          <button
            type="button"
            className="tc-link text-[var(--tc-danger-accent)]"
            data-testid={`exports-delete-${row.id}`}
            disabled={del.isPending}
            onClick={() => setPendingDelete(row)}
          >
            Delete
          </button>
        </>
      ),
    },
  ];

  return (
    <TcMantineProvider>
      <section data-testid="exported-reports">
        <header className="mb-6">
          <h1 className="page-title">Exported reports</h1>
          <p className="text-sm text-[var(--tc-muted)]">
            Reports you export from any page are recorded here for re-download. Generating a fresh export downloads a
            file immediately — this list keeps the history.
          </p>
        </header>

        <form
          className="mb-4 flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const draftSearch = String(new FormData(event.currentTarget).get("q") ?? "");
            change({ q: draftSearch.trim() || null, page: "1" });
          }}
        >
          <input
            key={search}
            name="q"
            type="search"
            aria-label="Search export history"
            maxLength={200}
            placeholder="Search all report file names"
            className="tc-input w-72"
            defaultValue={search}
          />
          <button type="submit" className="tc-btn" disabled={q.isFetching}>
            Search
          </button>
          <button
            type="button"
            className="tc-btn ml-auto"
            disabled={q.isFetching}
            onClick={() => {
              if (snapshotId === undefined && page === 1) void q.refetch();
              else {
                qc.removeQueries({ queryKey: ["exports", "history", undefined] });
                change({ snapshot: null, page: "1" });
              }
            }}
          >
            Refresh
          </button>
        </form>

        <QueryErrorNotice scope="report" error={q.error} fetching={q.isFetching} onRetry={() => q.refetch()} />

        {q.isLoading ? (
          <p className="py-16 text-center text-sm text-[var(--tc-text-muted)]">Loading…</p>
        ) : q.error ? null : rows.length === 0 ? (
          <div
            data-testid="exports-empty"
            className="rounded-md border border-dashed border-[var(--tc-border)] py-16 text-center"
          >
            <Icon name="columns" width={32} height={32} className="mx-auto mb-3 text-[var(--tc-text-faint)]" />
            <p className="text-sm text-[var(--tc-text-muted)]">
              {search
                ? "No reports match this file name."
                : "No exported reports yet. Use the Export button on any report, log, or object list page to create one."}
            </p>
          </div>
        ) : (
          <div data-testid="exports-table" data-mantine-table="exports">
            <DataTable<ExportRecord>
              className="tc-log-table"
              idAccessor="id"
              records={rows}
              columns={columns}
              highlightOnHover
              withTableBorder={false}
              customRowAttributes={(row) => ({ "data-testid": `exports-row-${row.id}` })}
            />
          </div>
        )}

        <MantinePager
          pageSize={pageSize}
          pageSizeOptions={[25, 100, 200]}
          onPageSize={(size) => change({ size: String(size), page: "1" })}
          from={rows.length === 0 ? 0 : offset + 1}
          to={offset + rows.length}
          total={q.data?.total}
          hasPrev={page > 1 && !q.isFetching}
          hasNext={Boolean(q.data?.hasMore) && !q.isFetching && !q.error}
          onPrev={() => change({ page: String(page - 1) })}
          onNext={() => change({ page: String(page + 1) })}
          page={page}
          onPage={(next) => change({ page: String(next) })}
          onExport={() => {}}
          showExport={false}
          testId="exports-pagination"
          rangeTestId="exports-page-range"
          prevLabel="Previous page"
          nextLabel="Next page"
          pageSizeLabel="Reports per page"
          rangeSeparator="en"
          zeroRange="0–0 of 0"
        />

        {del.error || download.error ? (
          <p role="alert" className="mt-4 text-sm text-[var(--tc-danger)]">
            {((del.error || download.error) as Error).message}
          </p>
        ) : null}
        <ConfirmDialog
          open={pendingDelete !== null}
          title="Delete export"
          message={
            pendingDelete ? `Delete "${pendingDelete.file_name}" from the export history? This cannot be undone.` : ""
          }
          confirmLabel="Delete"
          tone="danger"
          busy={del.isPending}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            if (!pendingDelete) return;
            del.mutate(pendingDelete.id, { onSettled: () => setPendingDelete(null) });
          }}
        />
      </section>
    </TcMantineProvider>
  );
}
