/**
 * @module web/src/pages/reports/ExportedReports
 * Reports → Exported reports（F7 #34）：列出已导出报表（名称/格式/日期/大小），支持检索、重下载与删除。
 */
import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionIcon, Button, TextInput, UnstyledButton } from "@mantine/core";
import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";

import ConfirmDialog from "../../components/ConfirmDialog";
import MantinePager from "../../components/MantinePager";
import QueryErrorNotice from "../../components/QueryErrorNotice";
import { Icon } from "../../components/icons";
import TcDataTable, { type TcDataTableColumn } from "../../components/TcDataTable";
import { deleteExport, fetchExportContent, formatBytes, listExportsPage, type ExportRecord } from "../../lib/exports";
import { formatDateTime } from "../../lib/display-format";
import { utcOffsetLabel, useDisplayTimezone } from "../../lib/display-timezone";

/**
 * Reports → Exported reports 页面组件。
 */
export default function ExportedReports() {
  const { t } = useTranslation();
  const displayTimezone = useDisplayTimezone();
  const zoneLabel = utcOffsetLabel(displayTimezone) ?? displayTimezone;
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
  // #1148：收敛到共享 TcDataTable。所有列显式 sortable:false —— 本表是服务端分页，
  // 客户端排序当前页会造成误导，顺序保持服务端原样。
  const columns: TcDataTableColumn<ExportRecord>[] = [
    {
      accessor: "file_name",
      title: t("report.exported.colFileName"),
      sortable: false,
      render: (row) => <span className="font-medium break-all">{row.file_name}</span>,
    },
    {
      accessor: "format",
      title: t("report.exported.colFormat"),
      width: 110,
      sortable: false,
      render: (row) => (
        <span className="rounded bg-[var(--tc-active)] px-1.5 py-0.5 text-xs uppercase text-[var(--tc-muted)]">
          {row.format}
        </span>
      ),
    },
    {
      accessor: "size_bytes",
      title: t("report.exported.colSize"),
      width: 110,
      sortable: false,
      render: (row) => formatBytes(row.size_bytes),
    },
    {
      accessor: "created_at",
      title: t("report.exported.colCreatedAt"),
      width: 220,
      sortable: false,
      // #1549 / F-DASH-26: same Settings → Main display timezone as reports/logs; raw ISO in tooltip.
      render: (row) => (
        <time dateTime={row.created_at} title={row.created_at} className="whitespace-nowrap">
          {formatDateTime(row.created_at) || row.created_at}
        </time>
      ),
    },
    {
      accessor: "actions",
      title: t("report.exported.colActions"),
      width: 190,
      sortable: false,
      textAlign: "right",
      render: (row) => (
        <>
          <UnstyledButton
            className="tc-link tc-row-link mr-4"
            data-testid={`exports-download-${row.id}`}
            disabled={download.isPending && download.variables?.id === row.id}
            onClick={() => download.mutate(row)}
          >
            {download.isPending && download.variables?.id === row.id
              ? t("report.exported.downloading")
              : t("report.exported.download")}
          </UnstyledButton>
          <UnstyledButton
            className="tc-link tc-row-link text-[var(--tc-neg)]"
            data-testid={`exports-delete-${row.id}`}
            disabled={del.isPending}
            onClick={() => setPendingDelete(row)}
          >
            {t("report.exported.delete")}
          </UnstyledButton>
        </>
      ),
    },
  ];

  return (
    <section data-testid="exported-reports">
      <header className="mb-3 flex flex-wrap items-center gap-2">
        <h1 className="page-title !mb-0 mr-2 shrink-0">{t("report.exported.heading")}</h1>
        <form
          className="tc-export-form flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const draftSearch = String(new FormData(event.currentTarget).get("q") ?? "");
            change({ q: draftSearch.trim() || null, page: "1" });
          }}
        >
          <TextInput
            key={search}
            name="q"
            type="search"
            size="sm"
            aria-label={t("report.exported.searchLabel")}
            maxLength={200}
            placeholder={t("report.exported.searchPlaceholder")}
            className="w-full sm:w-56"
            defaultValue={search}
          />
          <Button type="submit" variant="default" size="sm" disabled={q.isFetching}>
            {t("report.exported.search")}
          </Button>
          <ActionIcon
            variant="default"
            size="input-sm"
            aria-label={t("report.exported.refresh")}
            title={t("report.exported.refresh")}
            className="ml-auto"
            disabled={q.isFetching}
            onClick={() => {
              if (snapshotId === undefined && page === 1) void q.refetch();
              else {
                qc.removeQueries({ queryKey: ["exports", "history", undefined] });
                change({ snapshot: null, page: "1" });
              }
            }}
          >
            <Icon
              name="refresh"
              width={18}
              height={18}
              className={
                q.isFetching
                  ? "mx-auto animate-spin text-[var(--tc-text-muted)]"
                  : "mx-auto text-[var(--tc-text-muted)]"
              }
            />
          </ActionIcon>
        </form>
      </header>
      <p className="mb-3 text-xs text-[var(--tc-muted)]" data-testid="exports-timezone-note">
        {t("report.exported.timezoneNote", {
          zone: zoneLabel,
          defaultValue: `Times are shown in ${zoneLabel}.`,
        })}
      </p>

      <QueryErrorNotice scope="report" error={q.error} fetching={q.isFetching} onRetry={() => q.refetch()} />

      {q.isLoading ? (
        <p className="py-16 text-center text-sm text-[var(--tc-text-muted)]">{t("report.exported.loading")}</p>
      ) : q.error ? null : rows.length === 0 ? (
        <div
          data-testid="exports-empty"
          className="rounded-md border border-dashed border-[var(--tc-border)] py-16 text-center"
        >
          <Icon name="columns" width={32} height={32} className="mx-auto mb-3 text-[var(--tc-text-faint)]" />
          <p className="text-sm text-[var(--tc-text-muted)]">
            {search ? t("report.exported.emptySearch") : t("report.exported.empty")}
          </p>
          {search ? (
            <Button
              type="button"
              variant="default"
              size="sm"
              className="mt-3"
              data-testid="exports-clear-search"
              onClick={() => change({ q: null, page: "1" })}
            >
              {t("common.clearSearch", { defaultValue: "Clear search" })}
            </Button>
          ) : null}
        </div>
      ) : (
        <div data-testid="exports-table" data-mantine-table="exports">
          <TcDataTable<ExportRecord>
            rows={rows}
            columns={columns}
            getKey={(row) => row.id}
            emptyText={t("report.exported.empty")}
            getRowAttributes={(row) => ({ "data-testid": `exports-row-${row.id}` })}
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
        prevLabel={t("report.exported.prevPage")}
        nextLabel={t("report.exported.nextPage")}
        pageSizeLabel={t("report.exported.pageSize")}
        rangeSeparator="en"
        zeroRange={t("report.exported.zeroRange")}
      />

      {del.error || download.error ? (
        <p role="alert" className="mt-4 text-sm text-[var(--tc-neg)]">
          {((del.error || download.error) as Error).message}
        </p>
      ) : null}
      <ConfirmDialog
        open={pendingDelete !== null}
        title={t("report.exported.deleteDialogTitle")}
        message={pendingDelete ? t("report.exported.deleteConfirm", { name: pendingDelete.file_name }) : ""}
        confirmLabel={t("report.exported.delete")}
        tone="danger"
        busy={del.isPending}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (!pendingDelete) return;
          del.mutate(pendingDelete.id, { onSettled: () => setPendingDelete(null) });
        }}
      />
    </section>
  );
}
