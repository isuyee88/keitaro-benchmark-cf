// Archive.tsx —— Maintenance → Archive（F7 #7）。
// 归档 = DELETE 软删除；本页列出归档行，支持 Restore / Delete permanently / Delete all archive。
// 保留期读取 Settings → System 的 archiveRetentionDays，服务端在每次打开时清理过期行。
// #1549：全量 i18n；归档时间按 Settings → Main 展示时区统一格式化（title 保留原始 ISO）。
import { useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, ScrollArea } from "@mantine/core";
import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";

import type { EntityName } from "../../lib/entities";
import type { DataTableColumn } from "mantine-datatable";
import TcDataTable from "../../components/TcDataTable";
import { listArchive, purgeAllArchive, purgeArchived, restoreArchived, type ArchivedRow } from "../../lib/archive";
import { refreshEntityCache } from "../../lib/entity-cache";
import { useHelp } from "../../components/HelpPanel";
import ConfirmDialog from "../../components/ConfirmDialog";
import { archiveQueryParams, parseArchiveTab, type ArchiveTab } from "../../lib/maintenance-url";
import { nextTabIndex } from "../../lib/tab-navigation";
import { formatDateTime } from "../../lib/display-format";
import { useDisplayTimezone } from "../../lib/display-timezone";

const TABS: Array<{ key: EntityName | "users"; label: string; labelKey: string }> = [
  { key: "campaigns", label: "Campaigns", labelKey: "shell.nav.Campaigns" },
  { key: "flows", label: "Flows", labelKey: "shell.nav.Flows" },
  { key: "offers", label: "Offers", labelKey: "shell.nav.Offers" },
  { key: "landings", label: "Landing Pages", labelKey: "shell.nav.Landing Pages" },
  { key: "sources", label: "Traffic Sources", labelKey: "shell.nav.Traffic Sources" },
  { key: "networks", label: "Affiliate Networks", labelKey: "shell.nav.Affiliate Networks" },
  { key: "groups", label: "Groups", labelKey: "ui.Groups" },
  { key: "domains", label: "Domains", labelKey: "shell.nav.Domains" },
  { key: "users", label: "Users", labelKey: "shell.nav.Users" },
];

function rowLabel(row: ArchivedRow): string {
  for (const key of ["name", "hostname", "id"]) {
    const v = row[key];
    if (typeof v === "string" && v) return v;
  }
  return row.id;
}

function when(iso: string): string {
  return formatDateTime(iso) || iso;
}

export default function Archive() {
  const { t } = useTranslation();
  const help = useHelp();
  // 展示时区变化时重渲染（异步加载 / 设置更新后时间列不再停留在 UTC）。
  useDisplayTimezone();
  // #1547：Tab 入 URL（?tab=offers），刷新/分享/后退恢复；Tab 语义与方向键符合 WAI-ARIA tabs。
  const [params, setParams] = useSearchParams();
  const tab: ArchiveTab = parseArchiveTab(params);
  const setTab = (next: ArchiveTab) => setParams(archiveQueryParams(params, next));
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
  const tabText = (item: (typeof TABS)[number]) => t(item.labelKey, { defaultValue: item.label });
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const currentIndex = TABS.findIndex((item) => item.key === tab);
    const nextIndex = nextTabIndex(event.key, currentIndex, TABS.length);
    if (nextIndex === null) return;
    event.preventDefault();
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex]?.focus();
    setTab(TABS[nextIndex].key);
  };

  return (
    <section data-testid="maintenance-archive">
      <header className="mb-4 flex items-center gap-4">
        <h1 className="page-title mb-0">{t("maintenance.archive.title", { defaultValue: "Archive" })}</h1>
        <button type="button" className="tc-link inline-flex items-center gap-1" onClick={() => help.open("archive")}>
          {t("maintenance.archive.help", { defaultValue: "How to work with archive?" })}
        </button>
        <button
          type="button"
          className="tc-link ml-auto text-[var(--tc-danger-accent)]"
          data-testid="archive-delete-all"
          hidden={isUsers}
          disabled={busy || total === 0}
          title={
            total === 0
              ? t("maintenance.archive.emptyTitle", { defaultValue: "The archive is empty" })
              : t("maintenance.archive.deleteAllHint", { defaultValue: "Permanently delete every archived object" })
          }
          onClick={() => setConfirmState({ kind: "all" })}
        >
          {purgeAll.isPending
            ? t("maintenance.archive.deleting", { defaultValue: "Deleting…" })
            : t("maintenance.archive.deleteAll", { defaultValue: "Delete all archive" })}
        </button>
      </header>

      <p className="mb-4 rounded-md bg-[var(--tc-warning-bg)] px-4 py-3 text-sm text-[var(--tc-warning-text)]">
        {t("maintenance.archive.intro", {
          defaultValue:
            "Deleting an object moves it here instead of removing it. Archived objects are hidden from lists and do not participate in click routing.",
        })}
        {q.data && !isUsers && (
          <span data-testid="archive-retention">
            {" "}
            {q.data.retentionDays === null
              ? t("maintenance.archive.retentionUnreadable", {
                  defaultValue: "Retention: settings unreadable; automatic cleanup skipped.",
                })
              : q.data.retentionDays === 0
                ? t("maintenance.archive.retentionKeepAll", {
                    defaultValue: "Retention: keep all archived objects (Settings → System).",
                  })
                : t("maintenance.archive.retentionDays", {
                    days: q.data.retentionDays,
                    defaultValue: `Retention: ${q.data.retentionDays} day(s) (Settings → System); expired rows are removed when this page opens.`,
                  })}
          </span>
        )}
      </p>

      {/* #1582：移动端单行横滑由 Mantine ScrollArea 承担（不额外写显式横向溢出类），
          桌面 sm+ 仍可换行；键盘导航作用域保持在 tablist 自身。 */}
      <ScrollArea
        data-testid="archive-tabs-scroll"
        type="auto"
        scrollbars="x"
        scrollbarSize={6}
        offsetScrollbars="present"
        className="mb-4"
      >
        <div
          role="tablist"
          aria-label={t("maintenance.archive.tablist", { defaultValue: "Archive object types" })}
          onKeyDown={onTabKeyDown}
          className="flex w-max flex-nowrap gap-4 border-b border-[var(--tc-border)] text-sm sm:w-full sm:flex-wrap sm:gap-6"
        >
          {TABS.map((item) => (
            <button
              key={item.key}
              id={`archive-tab-${item.key}`}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              aria-controls="archive-panel"
              tabIndex={tab === item.key ? 0 : -1}
              data-testid={`archive-tab-${item.key}`}
              onClick={() => setTab(item.key)}
              className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-1 py-2.5 ${
                tab === item.key
                  ? "border-[var(--tc-text)] font-medium text-[var(--tc-text)]"
                  : "border-transparent text-[var(--tc-muted)]"
              }`}
            >
              {tabText(item)}
              {item.key !== "users" && counts?.[item.key] ? (
                <span className="ml-1 text-xs">({counts[item.key]})</span>
              ) : null}
            </button>
          ))}
        </div>
      </ScrollArea>

      <div role="tabpanel" id="archive-panel" aria-labelledby={`archive-tab-${tab}`}>
        {tab === "users" ? (
          <p className="py-16 text-center text-sm text-[var(--tc-text-muted)]">
            {t("maintenance.archive.usersUnavailable", {
              defaultValue:
                "Users cannot be archived: this deployment has a single environment-configured admin. Multi-user access control is not available yet.",
            })}
          </p>
        ) : q.isLoading ? (
          <p className="py-16 text-center text-sm text-[var(--tc-text-muted)]" data-testid="archive-loading">
            {t("common.loading", { defaultValue: "Loading…" })}
          </p>
        ) : q.error ? (
          <div
            role="alert"
            data-testid="archive-error"
            className="flex flex-wrap items-center gap-3 rounded-md border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] px-3 py-2 text-sm text-[var(--tc-danger)]"
          >
            <span>
              {t("maintenance.archive.loadFailed", {
                message: (q.error as Error).message,
                defaultValue: `Failed to load the archive: ${(q.error as Error).message}`,
              })}
            </span>
            <Button variant="default" onClick={() => void q.refetch()} loading={q.isFetching}>
              {t("common.retry", { defaultValue: "Retry" })}
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <p className="py-16 text-center text-sm text-[var(--tc-text-muted)]" data-testid="archive-empty">
            {t("maintenance.archive.empty", {
              type: tabText(TABS.find((item) => item.key === tab)!),
              defaultValue: `The ${TABS.find((item) => item.key === tab)?.label} archive is empty.`,
            })}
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
                  title: t("maintenance.archive.colObject", { defaultValue: "Object" }),
                  // #676：保留 per-row testid，e2e（settings.spec / parity·object-line）依赖 archive-row-<id>。
                  render: (row) => (
                    <span data-testid={`archive-row-${row.id}`}>
                      <span className="font-medium">{rowLabel(row)}</span>
                      <span className="ml-2 text-xs text-[var(--tc-text-muted)]">{row.id}</span>
                    </span>
                  ),
                },
                {
                  accessor: "archived_at",
                  title: t("maintenance.archive.colArchivedAt", { defaultValue: "Archived at" }),
                  render: (row) => (
                    <time dateTime={row.archived_at} title={row.archived_at} className="whitespace-nowrap">
                      {when(row.archived_at)}
                    </time>
                  ),
                },
                {
                  accessor: "__actions",
                  title: t("maintenance.archive.colActions", { defaultValue: "Actions" }),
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
                        {t("maintenance.archive.restore", { defaultValue: "Restore" })}
                      </button>
                      <button
                        type="button"
                        className="tc-link text-[var(--tc-danger-accent)]"
                        data-testid={`archive-purge-${row.id}`}
                        disabled={busy}
                        onClick={() => setConfirmState({ kind: "row", row })}
                      >
                        {t("maintenance.archive.purge", { defaultValue: "Delete permanently" })}
                      </button>
                    </span>
                  ),
                },
              ] satisfies DataTableColumn<ArchivedRow>[]
            }
          />
        )}
      </div>

      {restore.error || purge.error || purgeAll.error ? (
        <p role="alert" className="mt-4 text-sm text-[var(--tc-danger)]">
          {((restore.error || purge.error || purgeAll.error) as Error).message}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirmState !== null}
        title={
          confirmState?.kind === "all"
            ? t("maintenance.archive.deleteAll", { defaultValue: "Delete all archive" })
            : t("maintenance.archive.purge", { defaultValue: "Delete permanently" })
        }
        message={
          confirmState?.kind === "all"
            ? t("maintenance.archive.deleteAllConfirm", {
                total,
                defaultValue: `Permanently delete all ${total} archived object(s)? This cannot be undone.`,
              })
            : confirmState
              ? t("maintenance.archive.purgeConfirm", {
                  name: rowLabel(confirmState.row),
                  defaultValue: `Permanently delete "${rowLabel(confirmState.row)}"? This cannot be undone.`,
                })
              : ""
        }
        confirmLabel={t("maintenance.archive.confirmDelete", { defaultValue: "Delete" })}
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
