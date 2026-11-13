// ExportedReports.tsx —— Reports → Exported reports（F7 #34）。
// 列出已导出报表（名称/格式/日期/大小），支持重下载与删除；空态有提示。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { useSearchParams } from "react-router";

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

  return (
    <section data-testid="exported-reports">
      <header className="mb-6">
        <h1 className="page-title">Exported reports</h1>
        <p className="text-sm text-[var(--tc-muted)]">
          Reports you export from any page are recorded here for re-download. Generating a fresh export downloads a file
          immediately — this list keeps the history.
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

      {q.isLoading ? (
        <p className="py-16 text-center text-sm text-[var(--tc-text-muted)]">Loading…</p>
      ) : q.error ? (
        <div>
          <p role="alert" className="text-sm text-[var(--tc-danger)]">
            {(q.error as Error).message}
          </p>
          <button type="button" className="tc-btn mt-2" disabled={q.isFetching} onClick={() => void q.refetch()}>
            Retry
          </button>
        </div>
      ) : rows.length === 0 ? (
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
        <table className="tc-table" data-testid="exports-table">
          <thead>
            <tr>
              <th className="text-left">File name</th>
              <th className="text-left">Format</th>
              <th className="text-left">Size</th>
              <th className="text-left">Created at</th>
              <th className="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} data-testid={`exports-row-${row.id}`}>
                <td className="font-medium break-all">{row.file_name}</td>
                <td>
                  <span className="rounded bg-[var(--tc-active)] px-1.5 py-0.5 text-xs uppercase text-[var(--tc-muted)]">
                    {row.format}
                  </span>
                </td>
                <td>{formatBytes(row.size_bytes)}</td>
                <td>{when(row.created_at)}</td>
                <td className="text-right">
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
                    onClick={() => {
                      if (!window.confirm(`Delete "${row.file_name}" from the export history? This cannot be undone.`))
                        return;
                      del.mutate(row.id);
                    }}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <nav aria-label="Export history pagination" className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="tc-btn"
          aria-label="Previous page"
          disabled={page === 1 || q.isFetching}
          onClick={() => change({ page: String(page - 1) })}
        >
          Previous
        </button>
        <button
          type="button"
          className="tc-btn"
          aria-label="Next page"
          disabled={!q.data?.hasMore || q.isFetching || !!q.error}
          onClick={() => change({ page: String(page + 1) })}
        >
          Next
        </button>
        <label className="text-sm">
          Reports per page{" "}
          <select
            aria-label="Reports per page"
            className="tc-select ml-2"
            value={pageSize}
            onChange={(event) => change({ size: event.target.value, page: "1" })}
          >
            {[25, 100, 200].map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <span className="ml-2 text-sm text-[var(--tc-muted)]" data-testid="exports-page-range">
          {q.data && !q.error
            ? q.data.total > 0 && rows.length > 0
              ? `${offset + 1}–${offset + rows.length} of ${q.data.total}`
              : `0–0 of ${q.data.total}`
            : ""}
        </span>
      </nav>

      {del.error || download.error ? (
        <p role="alert" className="mt-4 text-sm text-[var(--tc-danger)]">
          {((del.error || download.error) as Error).message}
        </p>
      ) : null}
    </section>
  );
}
