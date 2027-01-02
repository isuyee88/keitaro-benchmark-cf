// SettingsAudit.tsx —— Settings → Audit（#613）：最近 25 条设置变更只读视图。
// 数据来自服务端 view 投影（白名单顶层字段名、无值）；读失败展示错误 + Retry，绝不伪装空列表。
// #1549：全量 i18n + 时间按 Settings → Main 展示时区统一格式化（title 保留原始 ISO）。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Button, NativeSelect, TextInput } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";
import { useTranslation } from "react-i18next";

import TcDataTable from "../../components/TcDataTable";
import { fetchSettingsAudit, type SettingsAuditEntry } from "../../lib/settings";
import { formatSettingsError } from "../../lib/settings-retry";
import { formatDateTime } from "../../lib/display-format";
import { utcOffsetLabel, useDisplayTimezone } from "../../lib/display-timezone";
import { SettingsShell } from "./SettingsShell";

function fmtTime(iso: string): string {
  return formatDateTime(iso) || iso;
}

/** #1148 / #1956：审计只读列表收口至 TcDataTable，保留 testid/文案与 e2e 契约并获得排序与列宽调整。 */
function AuditRows({ rows }: { rows: SettingsAuditEntry[] }) {
  const { t } = useTranslation();
  const columns = useMemo<DataTableColumn<SettingsAuditEntry>[]>(
    () => [
      {
        accessor: "changedAt",
        title: t("settings.audit.colTime", { defaultValue: "Time" }),
        render: (r) => (
          <time className="whitespace-nowrap text-[var(--tc-muted)]" dateTime={r.changedAt} title={r.changedAt}>
            {fmtTime(r.changedAt)}
          </time>
        ),
      },
      {
        accessor: "key",
        title: t("settings.audit.colField", { defaultValue: "Field" }),
        render: (r) => <span className="font-medium">{r.key}</span>,
      },
      {
        accessor: "actor",
        title: t("settings.audit.colActor", { defaultValue: "Actor" }),
      },
      {
        accessor: "__firstSave",
        title: "",
        sortable: false,
        render: (r) =>
          r.firstSave ? (
            <span className="rounded bg-[var(--tc-active)] px-1.5 py-0.5 text-xs">
              {t("settings.audit.firstSave", { defaultValue: "First save" })}
            </span>
          ) : null,
      },
      {
        accessor: "changedFields",
        title: t("settings.audit.colChangedFields", { defaultValue: "Changed fields" }),
        sortable: false,
        render: (r) => (
          <span className="text-[var(--tc-muted)]">
            {r.changedFields.length > 0 ? r.changedFields.join(", ") : "—"}
          </span>
        ),
      },
    ],
    [t],
  );
  return (
    <TcDataTable<SettingsAuditEntry>
      testId="settings-audit-list"
      rows={rows}
      columns={columns}
      getKey={(r) => String(r.id)}
      emptyText={t("settings.audit.empty", { defaultValue: "No settings changes recorded yet." })}
      resizableColumns
      storeColumnsKey="settings.audit.columns.v1"
    />
  );
}

function filterAuditRows(rows: SettingsAuditEntry[], query: string, keyFilter: string): SettingsAuditEntry[] {
  const q = query.trim().toLowerCase();
  if (!q && !keyFilter) return rows;
  return rows.filter((r) => {
    if (keyFilter && r.key !== keyFilter) return false;
    if (!q) return true;
    return (
      r.key.toLowerCase().includes(q) ||
      r.actor.toLowerCase().includes(q) ||
      r.changedFields.some((f) => f.toLowerCase().includes(q))
    );
  });
}

function AuditToolbar({
  query,
  keyFilter,
  availableKeys,
  shownCount,
  totalCount,
  isFetching,
  onQueryChange,
  onKeyFilterChange,
  onClear,
  onRefresh,
}: {
  query: string;
  keyFilter: string;
  availableKeys: string[];
  shownCount: number;
  totalCount: number;
  isFetching: boolean;
  onQueryChange: (val: string) => void;
  onKeyFilterChange: (val: string) => void;
  onClear: () => void;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const activeCount = (query.trim() ? 1 : 0) + (keyFilter ? 1 : 0);

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="settings-audit-toolbar">
      <TextInput
        aria-label={t("settings.audit.searchAria", { defaultValue: "Filter audit entries" })}
        className="w-full sm:w-[240px]"
        size="sm"
        data-testid="settings-audit-search"
        placeholder={t("settings.audit.searchPlaceholder", { defaultValue: "Search field, actor, or key…" })}
        value={query}
        onChange={(e) => onQueryChange(e.currentTarget.value)}
      />
      <NativeSelect
        aria-label={t("settings.audit.keyAria", { defaultValue: "Filter by setting key" })}
        className="w-full sm:w-[170px]"
        size="sm"
        data-testid="settings-audit-key-filter"
        value={keyFilter}
        onChange={(e) => onKeyFilterChange(e.currentTarget.value)}
        data={[
          { value: "", label: t("settings.audit.allKeys", { defaultValue: "All sections" }) },
          ...availableKeys.map((k) => ({ value: k, label: k })),
        ]}
      />
      {activeCount > 0 && (
        <>
          <Button type="button" variant="subtle" size="sm" data-testid="settings-audit-clear" onClick={onClear}>
            {t("common.clear", { defaultValue: "Clear" })} <span className="tabular-nums">({activeCount})</span>
          </Button>
          <span className="text-xs tabular-nums text-[var(--tc-muted)]" data-testid="settings-audit-filter-count">
            {shownCount} / {totalCount}
          </span>
        </>
      )}
      <Button
        type="button"
        variant="default"
        size="sm"
        className="ml-auto"
        data-testid="settings-audit-refresh"
        disabled={isFetching}
        onClick={onRefresh}
      >
        {t("common.refresh", { defaultValue: "Refresh" })}
      </Button>
    </div>
  );
}

function AuditContent({
  rows,
  isFetching,
  onRefresh,
}: {
  rows: SettingsAuditEntry[];
  isFetching: boolean;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [keyFilter, setKeyFilter] = useState("");
  if (rows.length === 0) {
    return (
      <p data-testid="settings-audit-empty" className="text-sm text-[var(--tc-muted)]">
        {t("settings.audit.empty", { defaultValue: "No settings changes recorded yet." })}
      </p>
    );
  }
  const availableKeys = Array.from(new Set(rows.map((r) => r.key))).sort();
  const filteredRows = filterAuditRows(rows, query, keyFilter);
  return (
    <>
      <AuditToolbar
        query={query}
        keyFilter={keyFilter}
        availableKeys={availableKeys}
        shownCount={filteredRows.length}
        totalCount={rows.length}
        isFetching={isFetching}
        onQueryChange={setQuery}
        onKeyFilterChange={setKeyFilter}
        onClear={() => {
          setQuery("");
          setKeyFilter("");
        }}
        onRefresh={onRefresh}
      />
      {filteredRows.length === 0 ? (
        <p data-testid="settings-audit-no-matches" className="text-sm text-[var(--tc-muted)]">
          {t("settings.audit.noMatches", { defaultValue: "No audit entries match the current filter." })}
        </p>
      ) : (
        <AuditRows rows={filteredRows} />
      )}
    </>
  );
}

export default function SettingsAudit() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const displayTimezone = useDisplayTimezone();
  const zoneLabel = utcOffsetLabel(displayTimezone) ?? displayTimezone;
  const [retryTick, setRetryTick] = useState(0);
  // #613 P1（同标签身份切换缓存隔离，security 复核确认）：本审计读沿用全局 QueryClient，
  // 登出→无 settings:read 成员登录后不得复用前管理员的缓存身份标记（actor/时间/key/字段名/firstSave）。
  // - gcTime:0：组件卸载后缓存随即回收，跨 session 不残留；
  // - staleTime:0：重挂载必重新拉取，避免“旧数据闪现”；
  // - AbortSignal 送达 fetch：卸载即取消在途请求，不让旧身份响应落回缓存/DOM。
  // 值投影本就不含值；服务端 requireAdmin 仍唯一鉴权边界（无 settings 权限 → 403）。
  const q = useQuery({
    queryKey: ["settings", "audit", retryTick],
    queryFn: ({ signal }) => fetchSettingsAudit(25, signal),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  // 卸载清在途：任何在途 audit 请求不得跨身份切换残留。
  useEffect(
    () => () => {
      void qc.cancelQueries({ queryKey: ["settings", "audit"], exact: false });
    },
    [qc],
  );

  if (q.isLoading) {
    return (
      <SettingsShell title={t("settings.audit.title", { defaultValue: "Settings audit" })}>
        <p className="text-sm text-[var(--tc-muted)]">{t("common.loading", { defaultValue: "Loading…" })}</p>
      </SettingsShell>
    );
  }

  if (q.error || !q.data) {
    return (
      <SettingsShell title={t("settings.audit.title", { defaultValue: "Settings audit" })}>
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          {q.error
            ? formatSettingsError(q.error)
            : t("settings.audit.loadFailed", { defaultValue: "Failed to load settings audit." })}
        </p>
        <div className="mt-3">
          <Button variant="default" onClick={() => setRetryTick((n) => n + 1)}>
            {t("common.retry", { defaultValue: "Retry" })}
          </Button>
        </div>
      </SettingsShell>
    );
  }

  return (
    <SettingsShell title={t("settings.audit.title", { defaultValue: "Settings audit" })} pageId="audit">
      <p className="mb-4 text-sm text-[var(--tc-muted)]">
        {t("settings.audit.intro", {
          defaultValue:
            "Shows the most recently recorded settings changes (latest 25). Only field names are shown; values are not exposed.",
        })}
      </p>
      <p className="mb-4 text-xs text-[var(--tc-text-muted)]" data-testid="settings-audit-timezone">
        {t("common.timezoneNote", {
          zone: zoneLabel,
          defaultValue: `Times are shown in ${zoneLabel}.`,
        })}
      </p>
      <AuditContent rows={q.data.rows} isFetching={q.isFetching} onRefresh={() => setRetryTick((n) => n + 1)} />
    </SettingsShell>
  );
}
