// Archive.tsx —— Maintenance → Archive（F7 #7）。
// 归档 = DELETE 软删除；本页列出归档行，支持 Restore / Delete permanently / Delete all archive。
// 保留期读取 Settings → System 的 archiveRetentionDays，服务端在每次打开时清理过期行。
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { EntityName } from "../../lib/entities";
import type { DataTableColumn } from "mantine-datatable";
import TcDataTable from "../../components/TcDataTable";
import { listArchive, purgeAllArchive, purgeArchived, restoreArchived, type ArchivedRow } from "../../lib/archive";
import { refreshEntityCache } from "../../lib/entity-cache";
import { useHelp } from "../../components/HelpPanel";
import ConfirmDialog from "../../components/ConfirmDialog";

const TABS: Array<{ key: EntityName | "users"; label: string }> = [
  { key: "campaigns", label: "Campaigns" },
  { key: "flows", label: "Flows" },
  { key: "offers", label: "Offers" },
  { key: "landings", label: "Landing Pages" },
  { key: "sources", label: "Traffic Sources" },
  { key: "networks", label: "Affiliate Networks" },
  { key: "groups", label: "Groups" },
  { key: "domains", label: "Domains" },
  { key: "users", label: "Users" },
];

function rowLabel(row: ArchivedRow): string {
  for (const key of ["name", "hostname", "id"]) {
    const v = row[key];
    if (typeof v === "string" && v) return v;
  }
  return row.id;
}

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

type ArchiveTab = EntityName | "users";

export default function Archive() {
  const help = useHelp();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab") as ArchiveTab | null;
  const tab: ArchiveTab = rawTab && TABS.some((t) => t.key === rawTab) ? rawTab : "campaigns";
  const setTab = (next: ArchiveTab) => {
    setSearchParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next === "campaigns") p.delete("tab");
        else p.set("tab", next);
        return p;
      },
      { replace: true },
    );
  };
  const [confirmState, setConfirmState] = useState<{ kind: "all" } | { kind: "row"; row: ArchivedRow } | null>(null);
  const qc = useQueryClient();
  const queryEntity: EntityName = tab === "users" ? "offers" : tab;
  const q = useQuery({
    queryKey: ["archive", queryEntity],
    queryFn: () => listArchive(queryEntity),
    retry: false,
    // Users 无归档能力：不为占位说明发起无意义的归档请求。
    enabled: tab !== "users",
  });

  const restore = useMutation({
    mutationFn: async (row: ArchivedRow) => {
      const entity = queryEntity;
      await restoreArchived(entity, row.id);
      return entity;
    },
    onSuccess: (entity, row) => refreshEntityCache(qc, entity, [row.id]),
  });
  const purge = useMutation({
    mutationFn: async (row: ArchivedRow) => {
      const entity = queryEntity;
      await purgeArchived(entity, row.id);
      return entity;
    },
    onSuccess: (entity, row) => refreshEntityCache(qc, entity, [row.id]),
  });
  const purgeAll = useMutation({ mutationFn: purgeAllArchive, onSuccess: () => refreshEntityCache(qc) });

  // Users 无归档能力：不展示其他 tab 缓存的 counts/retention，也不提供 Delete all。
  const counts = tab === "users" ? undefined : q.data?.counts;
  const total = useMemo(() => Object.values(counts ?? {}).reduce((a, b) => a + b, 0), [counts]);
  const rows = tab === "users" ? [] : (q.data?.rows ?? []);
  const busy = restore.isPending || purge.isPending || purgeAll.isPending;
  const isUsers = tab === "users";

  return (
    <section data-testid="maintenance-archive">
      <header className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="page-title !mb-0">Archive</h1>
        <button type="button" className="tc-link inline-flex items-center gap-1" onClick={() => help.open("archive")}>
          How to work with archive?
        </button>
        <button
          type="button"
          className="tc-link ml-auto text-[var(--tc-danger-accent)]"
          data-testid="archive-delete-all"
          hidden={isUsers}
          disabled={busy || total === 0}
          title={total === 0 ? "The archive is empty" : "Permanently delete every archived object"}
          onClick={() => setConfirmState({ kind: "all" })}
        >
          {purgeAll.isPending ? "Deleting…" : "Delete all archive"}
        </button>
      </header>

      <p className="mb-4 rounded-md bg-[var(--tc-warning-bg)] px-4 py-3 text-sm text-[var(--tc-warning-text)]">
        Deleting an object moves it here instead of removing it. Archived objects are hidden from lists and do not
        participate in click routing.
        {q.data && !isUsers && (
          <span data-testid="archive-retention">
            {" "}
            {q.data.retentionDays === null
              ? "Retention: settings unreadable; automatic cleanup skipped."
              : q.data.retentionDays === 0
                ? "Retention: keep all archived objects (Settings → System)."
                : `Retention: ${q.data.retentionDays} day(s) (Settings → System); expired rows are removed when this page opens.`}
          </span>
        )}
      </p>

      <div
        role="tablist"
        aria-label="Archive entities"
        className="mb-4 flex flex-nowrap gap-4 overflow-x-auto border-b border-[var(--tc-border)] text-sm sm:flex-wrap sm:gap-6"
      >
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            data-testid={`archive-tab-${t.key}`}
            onClick={() => setTab(t.key)}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-1 py-2.5 sm:pb-2 sm:pt-0 ${
              tab === t.key
                ? "border-[var(--tc-text)] font-medium text-[var(--tc-text)]"
                : "border-transparent text-[var(--tc-muted)]"
            }`}
          >
            {t.label}
            {t.key !== "users" && counts?.[t.key] ? <span className="ml-1 text-xs">({counts[t.key]})</span> : null}
          </button>
        ))}
      </div>

      {tab === "users" ? (
        <p className="py-16 text-center text-sm text-[var(--tc-text-muted)]">
          Users cannot be archived: this deployment has a single environment-configured admin. Multi-user access control
          is not available yet.
        </p>
      ) : q.isLoading ? (
        <p className="py-16 text-center text-sm text-[var(--tc-text-muted)]" data-testid="archive-loading">
          Loading…
        </p>
      ) : q.error ? (
        <p role="alert" className="text-sm text-[var(--tc-danger)]">
          {(q.error as Error).message}
        </p>
      ) : rows.length === 0 ? (
        <p className="py-16 text-center text-sm text-[var(--tc-text-muted)]" data-testid="archive-empty">
          The {TABS.find((t) => t.key === tab)?.label} archive is empty.
        </p>
      ) : (
        <TcDataTable
          rows={rows}
          getKey={(row) => row.id}
          testId="archive-table"
          emptyText=""
          resizableColumns
          storeColumnsKey="archive.columns.v1"
          columnToggleKey="archive.columns-visible.v1"
          columns={
            [
              {
                accessor: "object",
                title: "Object",
                // #676：保留 per-row testid，e2e（settings.spec / parity·object-line）依赖 archive-row-<id>。
                render: (row) => (
                  <span data-testid={`archive-row-${row.id}`}>
                    <span className="font-medium">{rowLabel(row)}</span>
                    <span className="ml-2 text-xs text-[var(--tc-text-muted)]">{row.id}</span>
                  </span>
                ),
              },
              { accessor: "archived_at", title: "Archived at", render: (row) => when(row.archived_at) },
              {
                accessor: "__actions",
                title: "Actions",
                textAlign: "right",
                render: (row) => (
                  <span className="flex justify-end gap-4">
                    <button
                      type="button"
                      className="tc-link mr-4"
                      data-testid={`archive-restore-${row.id}`}
                      disabled={busy}
                      onClick={() => restore.mutate(row)}
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      className="tc-link text-[var(--tc-danger-accent)]"
                      data-testid={`archive-purge-${row.id}`}
                      disabled={busy}
                      onClick={() => setConfirmState({ kind: "row", row })}
                    >
                      Delete permanently
                    </button>
                  </span>
                ),
              },
            ] satisfies DataTableColumn<ArchivedRow>[]
          }
        />
      )}

      {restore.error || purge.error || purgeAll.error ? (
        <p role="alert" className="mt-4 text-sm text-[var(--tc-danger)]">
          {((restore.error || purge.error || purgeAll.error) as Error).message}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirmState !== null}
        title={confirmState?.kind === "all" ? "Delete all archive" : "Delete permanently"}
        message={
          confirmState?.kind === "all"
            ? `Permanently delete all ${total} archived object(s)? This cannot be undone.`
            : confirmState
              ? `Permanently delete "${rowLabel(confirmState.row)}"? This cannot be undone.`
              : ""
        }
        confirmLabel="Delete"
        tone="danger"
        busy={busy}
        onCancel={() => setConfirmState(null)}
        onConfirm={() => {
          if (!confirmState) return;
          if (confirmState.kind === "all") purgeAll.mutate(undefined, { onSettled: () => setConfirmState(null) });
          else purge.mutate(confirmState.row, { onSettled: () => setConfirmState(null) });
        }}
      />
    </section>
  );
}
