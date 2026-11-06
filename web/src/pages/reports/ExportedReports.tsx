// ExportedReports.tsx —— Reports → Exported reports（F7 #34）。
// 列出已导出报表（名称/格式/日期/大小），支持重下载与删除；空态有提示。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Icon } from "../../components/icons";
import { deleteExport, fetchExportContent, formatBytes, listExports, type ExportRecord } from "../../lib/exports";

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export default function ExportedReports() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["exports"],
    queryFn: () => listExports(),
    retry: false,
  });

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

  const rows = q.data ?? [];

  return (
    <section data-testid="exported-reports">
      <header className="mb-6">
        <h1 className="page-title">Exported reports</h1>
        <p className="text-sm text-[var(--tc-muted)]">
          Reports you export from any page are recorded here for re-download. Generating a fresh export downloads a file
          immediately — this list keeps the history.
        </p>
      </header>

      {q.isLoading ? (
        <p className="py-16 text-center text-sm text-[var(--tc-text-muted)]">Loading…</p>
      ) : q.error ? (
        <p role="alert" className="text-sm text-[var(--tc-danger)]">
          {(q.error as Error).message}
        </p>
      ) : rows.length === 0 ? (
        <div
          data-testid="exports-empty"
          className="rounded-md border border-dashed border-[var(--tc-border)] py-16 text-center"
        >
          <Icon name="columns" width={32} height={32} className="mx-auto mb-3 text-[var(--tc-text-faint)]" />
          <p className="text-sm text-[var(--tc-text-muted)]">
            No exported reports yet. Use the Export button on any report, log, or object list page to create one.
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

      {del.error || download.error ? (
        <p role="alert" className="mt-4 text-sm text-[var(--tc-danger)]">
          {((del.error || download.error) as Error).message}
        </p>
      ) : null}
    </section>
  );
}
