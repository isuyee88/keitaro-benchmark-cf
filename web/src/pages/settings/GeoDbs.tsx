/**
 * @module web/src/pages/settings/GeoDbs
 * Settings page for Geo & IP database catalog, manual/automatic updates, and IP reputation rules.
 */
// GeoDbs.tsx —— Settings → Geo & IP DBs：数据库目录/状态（GET /api/admin/ip-dbs）+ 自动更新设置（PUT ip_dbs）。
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Checkbox, NativeSelect, Tabs } from "@mantine/core";
import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";

import {
  IP_DB_SOURCES,
  normalizeIpDbSettings,
  type IpDbSettings,
  type IpDbSourceSetting,
} from "../../../../shared/ip-db-sources";
import {
  normalizeIpReputationSettings,
  type IpProxyClass,
  type IpReputationSettings,
} from "../../../../shared/ip-reputation";
import type { DataTableColumn } from "mantine-datatable";
import { formatBytes } from "../../lib/exports";
import { formatDateTime, formatNumber } from "../../lib/display-format";
import { safeErrorMessage } from "../../lib/safe-error";
import { fetchIpDbs, rebuildIpDbIndex, updateIpDbs, type IpDbCatalogEntry } from "../../lib/settings";
import { isLastProxyClass, toggleProxyClass } from "../../lib/geo-db-form";
import { geoDbsQueryParams, parseGeoDbsTab, type GeoDbsTab } from "../../lib/maintenance-url";
import TcDataTable from "../../components/TcDataTable";
import { CheckCard, CheckLine, SettingsRow, SettingsShell, UnitInput } from "./SettingsShell";

type StatusKind = "ok" | "error" | "never" | "stale" | "disabled";

const CADENCE_DAYS: Record<string, number> = { daily: 1, weekly: 7, monthly: 30 };
const CADENCE_MS = 86_400_000;

const CADENCE_OPTIONS = ["daily", "weekly", "monthly"] as const;

const STATUS_CLASS: Record<StatusKind, string> = {
  disabled: "text-[var(--tc-muted)]",
  error: "text-[var(--tc-neg)]",
  never: "text-[var(--tc-muted)]",
  stale: "text-[var(--tc-warning-text)]",
  ok: "text-[var(--tc-pos)]",
};

function statusOf(entry: IpDbCatalogEntry, now: number): StatusKind {
  if (!entry.enabled) return "disabled";
  const st = entry.state;
  if (st.status === "error") return "error";
  if (!st.lastSuccessAt) return "never";
  const last = Date.parse(st.lastSuccessAt);
  if (Number.isFinite(last)) {
    const days = CADENCE_DAYS[entry.cadence] ?? 1;
    if (now - last > days * 2 * CADENCE_MS) return "stale";
  }
  return "ok";
}

function formatUpdated(iso: string | null): string {
  if (!iso) return "—";
  return formatDateTime(iso) || "—";
}

/** 目录表的归一化行：Cloudflare 能力行 + 可更新源行共用同一个 TcDataTable 数据模型。 */
interface GeoDbRow {
  key: string;
  /** 有值则在 <tr> 上挂 data-testid="ipdb-row-<id>"（e2e 依赖整行可达）。 */
  rowId?: string;
  name: string;
  nameSub?: string;
  status: string;
  statusClass: string;
  type: string;
  updated: string;
  size: string;
  records: string;
  /** Records 列下方的弱说明（如 record count unavailable）。 */
  recordsSub?: string;
  /** 目录源行携带 id，供 Actions 列触发单源 Update。 */
  entryId?: string;
}

interface GeoDbLabels {
  status: (kind: StatusKind) => string;
  kind: (kind: IpDbCatalogEntry["kind"]) => string;
  recordsUnavailable: string;
  cloudflareRows: GeoDbRow[];
}

function geoDbRows(catalog: IpDbCatalogEntry[], now: number, labels: GeoDbLabels): GeoDbRow[] {
  return [
    ...labels.cloudflareRows,
    ...catalog.map((entry) => {
      const status = statusOf(entry, now);
      const st = entry.state;
      return {
        key: entry.id,
        rowId: entry.id,
        name: entry.name,
        nameSub: entry.attribution,
        status: labels.status(status),
        statusClass: STATUS_CLASS[status],
        type: labels.kind(entry.kind),
        updated: formatUpdated(st.lastSuccessAt),
        size: typeof st.bytes === "number" ? formatBytes(st.bytes) : "—",
        records: typeof st.records === "number" ? formatNumber(st.records) : "—",
        recordsSub: st.error?.startsWith("count:") ? labels.recordsUnavailable : undefined,
        entryId: entry.id,
      };
    }),
  ];
}

/** spec §7：sources 只保存覆盖项——丢弃等于目录默认与未知 id 的条目。 */
function sourceOverrides(sources: IpDbSettings["sources"]): Record<string, IpDbSourceSetting> {
  const out: Record<string, IpDbSourceSetting> = {};
  for (const src of IP_DB_SOURCES) {
    const s = sources[src.id];
    if (!s) continue;
    if (s.enabled === src.defaultEnabled && s.cadence === src.defaultCadence) continue;
    out[src.id] = { enabled: s.enabled, cadence: s.cadence };
  }
  return out;
}

/** Geo & IP database catalog and reputation settings page. */
export default function GeoDbs({
  initial,
  reputation,
  onSave,
  saving,
  saved,
  error,
}: {
  initial: IpDbSettings;
  reputation: IpReputationSettings;
  onSave: (v: IpDbSettings, reputation: IpReputationSettings) => void;
  saving: boolean;
  saved: boolean;
  error?: string | null;
}) {
  const { t } = useTranslation();
  const statusLabel = (kind: StatusKind) =>
    t(`settings.geoDbs.status.${kind}`, {
      defaultValue: { disabled: "Disabled", error: "Error", never: "Never", stale: "Stale", ok: "OK" }[kind],
    });
  const kindLabel = (kind: IpDbCatalogEntry["kind"]) =>
    t(`settings.geoDbs.kind.${kind}`, {
      defaultValue: { asn: "ASN", ip: "IP ranges", context: "Context" }[kind],
    });
  const proxyClassLabel = (value: IpProxyClass) =>
    t(`settings.geoDbs.proxy.${value}`, {
      defaultValue: { tor: "Tor exit", vpn: "VPN", hosting: "Data center / cloud", abuse: "Abuse list" }[value],
    });
  const cloudflareRows: GeoDbRow[] = [
    {
      key: "cloudflare-request-cf",
      name: "Cloudflare request.cf",
      status: statusLabel("ok"),
      statusClass: "text-[var(--tc-pos)]",
      type: t("settings.geoDbs.cfRequestType", { defaultValue: "Country · Region · City · ASN" }),
      updated: t("settings.geoDbs.realtime", { defaultValue: "realtime" }),
      size: "—",
      records: "—",
    },
    {
      key: "cloudflare-bot-management",
      name: "Cloudflare Bot Management",
      status: t("settings.geoDbs.cfBotStatus", { defaultValue: "Not subscribed (Enterprise)" }),
      statusClass: "text-[var(--tc-muted)]",
      type: t("settings.geoDbs.cfBotType", { defaultValue: "Bot detection" }),
      updated: "—",
      size: "—",
      records: "—",
    },
  ];
  const qc = useQueryClient();
  const baseline = normalizeIpDbSettings(initial);
  const repBaseline = normalizeIpReputationSettings(reputation);
  const [params, setParams] = useSearchParams();
  const tab = parseGeoDbsTab(params);
  const setTab = (next: GeoDbsTab) => setParams(geoDbsQueryParams(params, next));
  const [draft, setDraft] = useState<IpDbSettings>(() => normalizeIpDbSettings(initial));
  const [rep, setRep] = useState<IpReputationSettings>(() => normalizeIpReputationSettings(reputation));
  const [updateError, setUpdateError] = useState<string | null>(null);
  // #1547：父级 settings 重新读回（保存 / 失效重取）后同步草稿基线，避免陈旧草稿覆盖服务端值。
  const [prevInitial, setPrevInitial] = useState(initial);
  const [prevReputation, setPrevReputation] = useState(reputation);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setDraft(normalizeIpDbSettings(initial));
  }
  if (prevReputation !== reputation) {
    setPrevReputation(reputation);
    setRep(normalizeIpReputationSettings(reputation));
  }

  const dirty =
    JSON.stringify(draft) !== JSON.stringify(baseline) || JSON.stringify(rep) !== JSON.stringify(repBaseline);

  // 失败时立即显示错误 + Retry（不自动重试，避免把失败页伪装成持续加载）。
  const q = useQuery({ queryKey: ["ip-dbs"], queryFn: fetchIpDbs, retry: false });

  const update = useMutation({
    mutationFn: (ids: string[] | undefined) => updateIpDbs(ids),
    onSuccess: () => {
      setUpdateError(null);
      void qc.invalidateQueries({ queryKey: ["ip-dbs"] });
    },
    onError: (e) => setUpdateError(safeErrorMessage(e)),
  });

  const rebuild = useMutation({
    mutationFn: rebuildIpDbIndex,
    onSuccess: () => {
      setUpdateError(null);
      void qc.invalidateQueries({ queryKey: ["ip-dbs"] });
    },
    onError: (e) => setUpdateError(safeErrorMessage(e)),
  });

  const pendingId =
    update.isPending && Array.isArray(update.variables) && update.variables.length === 1 ? update.variables[0] : null;

  const [now] = useState(() => Date.now());

  // #1547：目录只认真实响应；加载/失败时不合成 “Never” 行，避免把未知状态伪装成数据。
  const catalog: IpDbCatalogEntry[] = q.data?.sources ?? [];
  const anyEnabled = catalog.some((e) => e.enabled);

  const setSource = (id: string, patch: Partial<IpDbSourceSetting>) =>
    setDraft((d) => ({ ...d, sources: { ...d.sources, [id]: { ...d.sources[id], ...patch } } }));

  return (
    <SettingsShell
      title={t("settings.geoDbs.title", { defaultValue: "Geo & IP DBs" })}
      help={t("settings.geoDbs.help", { defaultValue: "How to work with GEO databases?" })}
      helpTopic="geo-dbs"
      wide
      dirty={dirty}
      saving={saving}
      saved={saved}
      error={error}
      onSave={() => onSave({ ...draft, sources: sourceOverrides(draft.sources) }, rep)}
    >
      {/* #1148/#1547：手写 tab → Mantine Tabs；Tab/Panel 自带 id、aria-controls、aria-labelledby 与方向键，
          Tab 写入 URL（?tab=settings），刷新/分享/后退恢复。 */}
      <Tabs value={tab} onChange={(value) => setTab(value === "settings" ? "settings" : "databases")}>
        <Tabs.List
          className="mb-4"
          variant="default"
          aria-label={t("settings.geoDbs.tabsAria", { defaultValue: "Geo DB views" })}
        >
          <Tabs.Tab value="databases">{t("settings.geoDbs.tab.databases", { defaultValue: "Databases" })}</Tabs.Tab>
          <Tabs.Tab value="settings">{t("settings.geoDbs.tab.settings", { defaultValue: "Settings" })}</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="databases">
          <Button variant="default" onClick={() => update.mutate(undefined)} disabled={update.isPending || !anyEnabled}>
            {update.isPending && pendingId === null
              ? t("settings.geoDbs.updating", { defaultValue: "Updating…" })
              : t("settings.geoDbs.updateAll", { defaultValue: "Update all" })}
          </Button>

          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-[var(--tc-text-muted)]">
            <span data-testid="ipdb-index-status">
              {t("settings.geoDbs.reputationIndex", { defaultValue: "Reputation index:" })}{" "}
              {q.data?.index?.generation
                ? `${q.data.index.generation} · ${q.data.index.buckets?.v4 ?? 0} v4 / ${q.data.index.buckets?.v6 ?? 0} v6 buckets`
                : q.isError
                  ? t("settings.geoDbs.indexUnavailable", { defaultValue: "unavailable" })
                  : t("settings.geoDbs.indexNotBuilt", { defaultValue: "not built" })}
            </span>
            <Button variant="default" onClick={() => rebuild.mutate()} disabled={rebuild.isPending}>
              {rebuild.isPending
                ? t("settings.geoDbs.rebuilding", { defaultValue: "Rebuilding…" })
                : t("settings.geoDbs.rebuildIndex", { defaultValue: "Rebuild index" })}
            </Button>
          </div>

          {q.isSuccess && !anyEnabled && (
            <p className="mt-2 text-xs text-[var(--tc-text-muted)]">
              {t("settings.geoDbs.noSourcesEnabled", {
                defaultValue: "No sources enabled. Enable at least one source in Settings to run Update all.",
              })}
            </p>
          )}

          {updateError && (
            <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
              {updateError}
            </p>
          )}
          {q.isLoading && (
            <div
              role="status"
              aria-busy="true"
              data-testid="geo-dbs-loading"
              className="mt-3 space-y-2 rounded-md border border-[var(--tc-border)] p-4"
            >
              <span className="sr-only">
                {t("settings.geoDbs.loading", { defaultValue: "Loading IP database status…" })}
              </span>
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className="h-4 animate-pulse rounded bg-[var(--tc-surface-muted)]" />
              ))}
            </div>
          )}
          {q.isError && (
            <div
              role="alert"
              data-testid="geo-dbs-error"
              className="mt-3 flex flex-wrap items-center gap-3 rounded-md border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] px-3 py-2 text-sm text-[var(--tc-neg)]"
            >
              <span>
                {t("settings.geoDbs.loadFailed", {
                  message: (q.error as Error).message,
                  defaultValue: `Failed to load IP database status: ${(q.error as Error).message}`,
                })}
              </span>
              <Button variant="default" onClick={() => void q.refetch()} loading={q.isFetching}>
                {t("common.retry", { defaultValue: "Retry" })}
              </Button>
            </div>
          )}

          <div className="mt-3 overflow-x-auto border-y border-[var(--tc-border)]" data-testid="geo-dbs-table">
            {!q.isLoading && !q.isError && (
              <TcDataTable<GeoDbRow>
                rows={geoDbRows(catalog, now, {
                  status: statusLabel,
                  kind: kindLabel,
                  recordsUnavailable: t("settings.geoDbs.recordsUnavailable", {
                    defaultValue: "record count unavailable",
                  }),
                  cloudflareRows,
                })}
                getKey={(row) => row.key}
                getRowAttributes={(row) => (row.rowId ? { "data-testid": `ipdb-row-${row.rowId}` } : {})}
                emptyText={t("common.noData", { defaultValue: "No data" })}
                resizableColumns
                storeColumnsKey="geo-dbs.columns.v1"
                columnToggleKey="geo-dbs.columns-visible.v1"
                fetching={q.isFetching}
                columns={
                  [
                    {
                      accessor: "name",
                      title: t("ui.Name", { defaultValue: "Name" }),
                      render: (row) =>
                        row.nameSub ? (
                          <div>
                            <div>{row.name}</div>
                            <div className="text-xs text-[var(--tc-text-muted)]">{row.nameSub}</div>
                          </div>
                        ) : (
                          row.name
                        ),
                    },
                    {
                      accessor: "status",
                      title: t("ui.Status", { defaultValue: "Status" }),
                      width: 130,
                      render: (row) => <span className={row.statusClass}>{row.status}</span>,
                    },
                    {
                      accessor: "type",
                      title: t("settings.geoDbs.colType", { defaultValue: "Type" }),
                      width: 150,
                      render: (row) => row.type,
                    },
                    {
                      accessor: "updated",
                      title: t("settings.geoDbs.colUpdated", { defaultValue: "Updated" }),
                      width: 170,
                      render: (row) => row.updated,
                    },
                    {
                      accessor: "size",
                      title: t("settings.geoDbs.colSize", { defaultValue: "Size" }),
                      width: 90,
                      render: (row) => row.size,
                    },
                    {
                      accessor: "records",
                      title: t("settings.geoDbs.colRecords", { defaultValue: "Records" }),
                      width: 100,
                      render: (row) =>
                        row.recordsSub ? (
                          <>
                            {row.records}
                            <div className="text-xs text-[var(--tc-text-muted)]">{row.recordsSub}</div>
                          </>
                        ) : (
                          row.records
                        ),
                    },
                    {
                      accessor: "__actions",
                      title: t("ui.Actions", { defaultValue: "Actions" }),
                      width: 120,
                      sortable: false,
                      render: (row) =>
                        row.entryId ? (
                          <Button
                            type="button"
                            variant="default"
                            size="xs"
                            onClick={() => update.mutate([row.entryId!])}
                            disabled={update.isPending}
                          >
                            {pendingId === row.entryId
                              ? t("settings.geoDbs.updating", { defaultValue: "Updating…" })
                              : t("settings.geoDbs.update", { defaultValue: "Update" })}
                          </Button>
                        ) : null,
                    },
                  ] satisfies DataTableColumn<GeoDbRow>[]
                }
              />
            )}
          </div>
        </Tabs.Panel>
        <Tabs.Panel value="settings">
          <div className="max-w-[588px] space-y-6">
            <CheckCard>
              <CheckLine
                checked={draft.autoUpdate}
                onChange={(v) => setDraft((d) => ({ ...d, autoUpdate: v }))}
                hint={t("settings.geoDbs.autoUpdateHint", {
                  defaultValue: "Automatically fetch updated databases on the configured schedule.",
                })}
              >
                {t("settings.geoDbs.autoUpdateLabel", { defaultValue: "Enable automatic updates" })}
              </CheckLine>
            </CheckCard>

            <SettingsRow label={t("settings.geoDbs.updateTimeUtc", { defaultValue: "Update time (UTC)" })}>
              <div className="flex items-center gap-2">
                <UnitInput
                  value={draft.updateHourUtc}
                  min={0}
                  max={23}
                  unit={t("settings.geoDbs.unitHour", { defaultValue: "hour" })}
                  onChange={(v) => setDraft((d) => ({ ...d, updateHourUtc: v }))}
                />
                <UnitInput
                  value={draft.updateMinuteUtc}
                  min={0}
                  max={59}
                  unit={t("settings.geoDbs.unitMinute", { defaultValue: "minute" })}
                  onChange={(v) => setDraft((d) => ({ ...d, updateMinuteUtc: v }))}
                />
              </div>
            </SettingsRow>

            <div>
              <h3 className="mb-2 text-sm font-medium text-[var(--tc-text)]">
                {t("settings.geoDbs.sourcesTitle", { defaultValue: "Sources" })}
              </h3>
              <div data-testid="geo-db-sources-grid" className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
                {IP_DB_SOURCES.map((src) => {
                  const setting = draft.sources[src.id];
                  return (
                    <div
                      key={src.id}
                      className="flex min-w-0 items-center gap-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        {/* #1148：原生 checkbox → Mantine Checkbox；label 只放 src.name 保持可访问名精确
                          （e2e getByRole('checkbox',{name:'IPLogs Tor exits'})），attribution 放标签下方。 */}
                        <Checkbox
                          label={src.name}
                          checked={setting.enabled}
                          onChange={(e) => setSource(src.id, { enabled: e.currentTarget.checked })}
                        />
                        <div className="mt-0.5 pl-6 text-xs text-[var(--tc-text-muted)]">{src.attribution}</div>
                      </div>
                      <NativeSelect
                        aria-label={t("settings.geoDbs.cadenceAria", {
                          name: src.name,
                          defaultValue: `Cadence for ${src.name}`,
                        })}
                        className="shrink-0"
                        size="xs"
                        value={setting.cadence}
                        onChange={(e) =>
                          setSource(src.id, { cadence: e.currentTarget.value as IpDbSourceSetting["cadence"] })
                        }
                      >
                        {CADENCE_OPTIONS.map((c) => (
                          <option key={c} value={c}>
                            {t(`settings.geoDbs.cadence.${c}`, {
                              defaultValue: c[0].toUpperCase() + c.slice(1),
                            })}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="mt-6 space-y-3">
              <h3 className="text-sm font-medium text-[var(--tc-text)]">
                {t("settings.geoDbs.ipRepTitle", { defaultValue: "IP reputation" })}
              </h3>
              <CheckCard>
                <CheckLine
                  checked={rep.enabled}
                  onChange={(v) => setRep((current) => ({ ...current, enabled: v }))}
                  hint={t("settings.geoDbs.ipRepHint", {
                    defaultValue: "Adds ip_class / ip_proxy / ip_score to clicks. Observation does not change isBot.",
                  })}
                >
                  {t("settings.geoDbs.enableIpRep", { defaultValue: "Enable IP reputation" })}
                </CheckLine>
              </CheckCard>
              <CheckCard>
                <CheckLine
                  checked={!rep.observeOnly}
                  onChange={(v) => setRep((current) => ({ ...current, observeOnly: !v }))}
                  hint={t("settings.geoDbs.applyIpClassHint", {
                    defaultValue:
                      "Off = observe only: marks are recorded but Campaign ip_class rules and Flow proxy/ip_class filters do not act. On = those rules can 404, redirect or route traffic.",
                  })}
                >
                  {t("settings.geoDbs.applyIpClassLabel", {
                    defaultValue: "Apply IP class to Campaign lists and Flow filters",
                  })}
                </CheckLine>
              </CheckCard>
              <div>
                <div className="mb-1 text-xs text-[var(--tc-text-muted)]">
                  {t("settings.geoDbs.classesCounted", { defaultValue: "Classes counted as proxy" })}
                </div>
                <div className="flex flex-wrap gap-4 text-sm text-[var(--tc-text)]">
                  {(["tor", "vpn", "hosting", "abuse"] as const).map((value) => {
                    const last = isLastProxyClass(rep.proxyClasses, value);
                    return (
                      <Checkbox
                        key={value}
                        size="sm"
                        label={proxyClassLabel(value)}
                        checked={rep.proxyClasses.includes(value)}
                        disabled={last}
                        title={
                          last
                            ? t("settings.geoDbs.lastClassLockedTitle", {
                                defaultValue: "At least one class must remain counted as proxy.",
                              })
                            : undefined
                        }
                        onChange={(e) => {
                          const next = toggleProxyClass(rep.proxyClasses, value, e.currentTarget.checked);
                          if (!next.blocked) {
                            setRep((current) => ({ ...current, proxyClasses: next.classes }));
                          }
                        }}
                      />
                    );
                  })}
                </div>
                {rep.proxyClasses.length === 1 && (
                  <p className="mt-1 text-xs text-[var(--tc-text-muted)]" data-testid="geo-proxy-min-note">
                    {t("settings.geoDbs.lastClassLockedNote", {
                      defaultValue:
                        "At least one class must remain counted as proxy, so the last selected class is locked.",
                    })}
                  </p>
                )}
              </div>
              <CheckCard>
                <CheckLine
                  checked={rep.useTrustedLists}
                  onChange={(v) => setRep((current) => ({ ...current, useTrustedLists: v }))}
                  hint={t("settings.geoDbs.trustedHint", {
                    defaultValue:
                      "Reuses the trusted IP/ASN lists from Bot settings; matches are classified clean with score 0.",
                  })}
                >
                  {t("settings.geoDbs.useTrustedLabel", { defaultValue: "Use trusted IP / ASN lists" })}
                </CheckLine>
              </CheckCard>
            </div>

            <p className="text-xs text-[var(--tc-text-muted)]">
              {t("settings.geoDbs.dataNote", {
                defaultValue:
                  "Data: iplogs.com (CC BY 4.0), Tor Project, cloud providers (AWS, Google Cloud, Cloudflare, DigitalOcean, Oracle, Fastly), FireHOL, Spamhaus.",
              })}
            </p>
          </div>
        </Tabs.Panel>
      </Tabs>
    </SettingsShell>
  );
}
