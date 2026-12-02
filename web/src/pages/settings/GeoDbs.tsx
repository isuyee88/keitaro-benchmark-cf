// GeoDbs.tsx —— Settings → Geo & IP DBs：数据库目录/状态（GET /api/admin/ip-dbs）+ 自动更新设置（PUT ip_dbs）。
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Table } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";

import {
  IP_DB_SOURCES,
  normalizeIpDbSettings,
  type IpDbSettings,
  type IpDbSourceSetting,
} from "../../../../shared/ip-db-sources";
import type { IpProxyClass, IpReputationSettings } from "../../../../shared/ip-reputation";
import TcDataTable from "../../components/TcDataTable";
import { formatBytes } from "../../lib/exports";
import { fetchIpDbs, rebuildIpDbIndex, updateIpDbs, type IpDbCatalogEntry, type IpDbState } from "../../lib/settings";
import { CheckCard, CheckLine, SettingsRow, SettingsShell, UnitInput } from "./SettingsShell";

type Tab = "databases" | "settings";
type StatusKind = "ok" | "error" | "never" | "stale" | "disabled";

const CADENCE_DAYS: Record<string, number> = { daily: 1, weekly: 7, monthly: 30 };
const CADENCE_MS = 86_400_000;

const CADENCE_OPTIONS = ["daily", "weekly", "monthly"] as const;

const PROXY_CLASS_LABEL: Record<IpProxyClass, string> = {
  tor: "Tor exit",
  vpn: "VPN",
  hosting: "Data center / cloud",
  abuse: "Abuse list",
};

const KIND_LABEL = { asn: "ASN", ip: "IP ranges", context: "Context" } as const;

const STATUS_LABEL: Record<StatusKind, string> = {
  disabled: "Disabled",
  error: "Error",
  never: "Never",
  stale: "Stale",
  ok: "OK",
};

const STATUS_CLASS: Record<StatusKind, string> = {
  disabled: "text-[var(--tc-muted)]",
  error: "text-[var(--tc-neg)]",
  never: "text-[var(--tc-muted)]",
  stale: "text-[var(--tc-warning-text)]",
  ok: "text-[var(--tc-success)]",
};

const CLOUDFLARE_ROWS = [
  {
    name: "Cloudflare request.cf",
    status: "OK",
    statusClass: "text-[var(--tc-success)]",
    type: "Country · Region · City · ASN",
    updated: "realtime",
  },
  {
    name: "Cloudflare Bot Management",
    status: "Not subscribed (Enterprise)",
    statusClass: "text-[var(--tc-muted)]",
    type: "Bot detection",
    updated: "—",
  },
];

/** Unified row for the TcDataTable —— merges the static Cloudflare capability rows with the live catalog entries. */
type GeoDbRow = {
  key: string;
  /** Present only on live catalog rows (drives the per-row testid and the Update action). */
  entryId?: string;
  name: string;
  attribution?: string;
  statusText: string;
  statusClass: string;
  typeText: string;
  updated: string;
  sizeText: string;
  recordsText: string;
  recordsNote?: string;
};

function neverState(sourceId: string): IpDbState {
  return {
    sourceId,
    status: "never",
    lastAttemptAt: null,
    lastSuccessAt: null,
    etag: null,
    lastModified: null,
    bytes: null,
    records: null,
    sha256: null,
    httpStatus: null,
    error: null,
  };
}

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
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().slice(0, 19).replace("T", " ");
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
  const qc = useQueryClient();
  const baseline = normalizeIpDbSettings(initial);
  const [tab, setTab] = useState<Tab>("databases");
  const [draft, setDraft] = useState<IpDbSettings>(baseline);
  const [rep, setRep] = useState<IpReputationSettings>(reputation);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const dirty =
    JSON.stringify(draft) !== JSON.stringify(baseline) || JSON.stringify(rep) !== JSON.stringify(reputation);

  const q = useQuery({ queryKey: ["ip-dbs"], queryFn: fetchIpDbs });

  const update = useMutation({
    mutationFn: (ids: string[] | undefined) => updateIpDbs(ids),
    onSuccess: () => {
      setUpdateError(null);
      void qc.invalidateQueries({ queryKey: ["ip-dbs"] });
    },
    onError: (e) => setUpdateError((e as Error).message),
  });

  const rebuild = useMutation({
    mutationFn: rebuildIpDbIndex,
    onSuccess: () => {
      setUpdateError(null);
      void qc.invalidateQueries({ queryKey: ["ip-dbs"] });
    },
    onError: (e) => setUpdateError((e as Error).message),
  });

  const pendingId =
    update.isPending && Array.isArray(update.variables) && update.variables.length === 1 ? update.variables[0] : null;

  const catalog: IpDbCatalogEntry[] =
    q.data && q.data.sources.length > 0
      ? q.data.sources
      : IP_DB_SOURCES.map((src) => ({
          ...src,
          enabled: baseline.sources[src.id]?.enabled ?? src.defaultEnabled,
          cadence: baseline.sources[src.id]?.cadence ?? src.defaultCadence,
          state: neverState(src.id),
        }));

  const [now] = useState(() => Date.now());

  const anyEnabled = catalog.some((e) => e.enabled);

  const rows: GeoDbRow[] = [
    ...CLOUDFLARE_ROWS.map((r) => ({
      key: `cf-${r.name}`,
      name: r.name,
      attribution: undefined,
      statusText: r.status,
      statusClass: r.statusClass,
      typeText: r.type,
      updated: r.updated,
      sizeText: "—",
      recordsText: "—",
      recordsNote: undefined,
    })),
    ...catalog.map((entry) => {
      const status = statusOf(entry, now);
      const st = entry.state;
      return {
        key: entry.id,
        entryId: entry.id,
        name: entry.name,
        attribution: entry.attribution,
        statusText: STATUS_LABEL[status],
        statusClass: STATUS_CLASS[status],
        typeText: KIND_LABEL[entry.kind],
        updated: formatUpdated(st.lastSuccessAt),
        sizeText: typeof st.bytes === "number" ? formatBytes(st.bytes) : "—",
        recordsText: typeof st.records === "number" ? st.records.toLocaleString() : "—",
        recordsNote: st.error?.startsWith("count:") ? "record count unavailable" : undefined,
      };
    }),
  ];

  const setSource = (id: string, patch: Partial<IpDbSourceSetting>) =>
    setDraft((d) => ({ ...d, sources: { ...d.sources, [id]: { ...d.sources[id], ...patch } } }));

  return (
    <SettingsShell
      title="Geo & IP DBs"
      help="How to work with GEO databases?"
      helpTopic="geo-dbs"
      wide
      dirty={dirty}
      saving={saving}
      saved={saved}
      error={error}
      onSave={() => onSave({ ...draft, sources: sourceOverrides(draft.sources) }, rep)}
    >
      <div className="mb-4 flex gap-6 border-b border-[var(--tc-border)] text-sm">
        {(["databases", "settings"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-1 pb-2 capitalize ${
              tab === t
                ? "border-[var(--tc-text)] font-medium text-[var(--tc-text)]"
                : "border-transparent text-[var(--tc-muted)]"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === "databases" ? (
        <>
          <button
            type="button"
            className="tc-btn"
            onClick={() => update.mutate(undefined)}
            disabled={update.isPending || !anyEnabled}
          >
            {update.isPending && pendingId === null ? "Updating…" : "Update all"}
          </button>

          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-[var(--tc-text-muted)]">
            <span data-testid="ipdb-index-status">
              Reputation index:{" "}
              {q.data?.index?.generation
                ? `${q.data.index.generation} · ${q.data.index.buckets?.v4 ?? 0} v4 / ${q.data.index.buckets?.v6 ?? 0} v6 buckets`
                : "not built"}
            </span>
            <button type="button" className="tc-btn" onClick={() => rebuild.mutate()} disabled={rebuild.isPending}>
              {rebuild.isPending ? "Rebuilding…" : "Rebuild index"}
            </button>
          </div>

          {!anyEnabled && (
            <p className="mt-2 text-xs text-[var(--tc-text-muted)]">
              No sources enabled. Enable at least one source in Settings to run Update all.
            </p>
          )}

          {updateError && (
            <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
              {updateError}
            </p>
          )}
          {q.error && (
            <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
              {(q.error as Error).message}
            </p>
          )}

          <div className="mt-3 overflow-x-auto border-y border-[var(--tc-border)]">
            <div data-testid="geo-dbs-table">
              <TcDataTable<GeoDbRow>
                rows={rows}
                getKey={(row) => row.key}
                emptyText="No sources"
                columns={
                  [
                    {
                      accessor: "name",
                      title: "Name",
                      render: (row) => (
                        <div>
                          <div>{row.name}</div>
                          {row.attribution ? (
                            <div className="text-xs text-[var(--tc-text-muted)]">{row.attribution}</div>
                          ) : null}
                        </div>
                      ),
                    },
                    {
                      accessor: "status",
                      title: "Status",
                      width: 130,
                      render: (row) => <span className={row.statusClass}>{row.statusText}</span>,
                    },
                    { accessor: "type", title: "Type", width: 150, render: (row) => row.typeText },
                    { accessor: "updated", title: "Updated", width: 170, render: (row) => row.updated },
                    { accessor: "size", title: "Size", width: 90, render: (row) => row.sizeText },
                    {
                      accessor: "records",
                      title: "Records",
                      width: 100,
                      render: (row) => (
                        <>
                          {row.recordsText}
                          {row.recordsNote ? (
                            <div className="text-xs text-[var(--tc-text-muted)]">{row.recordsNote}</div>
                          ) : null}
                        </>
                      ),
                    },
                    {
                      accessor: "actions",
                      title: "Actions",
                      width: 120,
                      render: (row) => {
                        const id = row.entryId;
                        if (!id) return null;
                        return (
                          <button
                            type="button"
                            className="tc-btn"
                            onClick={() => update.mutate([id])}
                            disabled={update.isPending}
                          >
                            {pendingId === id ? "Updating…" : "Update"}
                          </button>
                        );
                      },
                    },
                  ] satisfies DataTableColumn<GeoDbRow>[]
                }
                rowFactory={({ record, children, rowProps }) => (
                  <Table.Tr
                    {...rowProps}
                    {...(record.entryId ? { "data-testid": `ipdb-row-${record.entryId}` } : {})}
                  >
                    {children}
                  </Table.Tr>
                )}
              />
            </div>
          </div>
        </>
      ) : (
        <div className="max-w-[588px] space-y-6">
          <CheckCard>
            <CheckLine
              checked={draft.autoUpdate}
              onChange={(v) => setDraft((d) => ({ ...d, autoUpdate: v }))}
              hint="Automatically fetch updated databases on the configured schedule."
            >
              Enable automatic updates
            </CheckLine>
          </CheckCard>

          <SettingsRow label="Update time (UTC)">
            <div className="flex items-center gap-2">
              <UnitInput
                value={draft.updateHourUtc}
                min={0}
                max={23}
                unit="hour"
                onChange={(v) => setDraft((d) => ({ ...d, updateHourUtc: v }))}
              />
              <UnitInput
                value={draft.updateMinuteUtc}
                min={0}
                max={59}
                unit="minute"
                onChange={(v) => setDraft((d) => ({ ...d, updateMinuteUtc: v }))}
              />
            </div>
          </SettingsRow>

          <div>
            <h3 className="mb-2 text-sm font-medium text-[var(--tc-text)]">Sources</h3>
            <div className="overflow-hidden rounded-md border border-[var(--tc-border)]">
              {IP_DB_SOURCES.map((src) => {
                const setting = draft.sources[src.id];
                return (
                  <div
                    key={src.id}
                    className="flex items-center gap-3 border-b border-[var(--tc-border)] px-3 py-2 last:border-b-0"
                  >
                    <label className="flex min-w-0 flex-1 items-start gap-2 text-sm text-[var(--tc-text)]">
                      <input
                        type="checkbox"
                        className="mt-[2px]"
                        checked={setting.enabled}
                        onChange={(e) => setSource(src.id, { enabled: e.target.checked })}
                      />
                      <span className="min-w-0">
                        <div className="truncate">{src.name}</div>
                        <div className="text-xs text-[var(--tc-text-muted)]">{src.attribution}</div>
                      </span>
                    </label>
                    <select
                      aria-label={`Cadence for ${src.name}`}
                      className="tc-select"
                      value={setting.cadence}
                      onChange={(e) => setSource(src.id, { cadence: e.target.value as IpDbSourceSetting["cadence"] })}
                    >
                      {CADENCE_OPTIONS.map((c) => (
                        <option key={c} value={c}>
                          {c[0].toUpperCase() + c.slice(1)}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="mt-6 space-y-3">
            <h3 className="text-sm font-medium text-[var(--tc-text)]">IP reputation</h3>
            <CheckCard>
              <CheckLine
                checked={rep.enabled}
                onChange={(v) => setRep((current) => ({ ...current, enabled: v }))}
                hint="Adds ip_class / ip_proxy / ip_score to clicks. Observation does not change isBot."
              >
                Enable IP reputation
              </CheckLine>
            </CheckCard>
            <CheckCard>
              <CheckLine
                checked={!rep.observeOnly}
                onChange={(v) => setRep((current) => ({ ...current, observeOnly: !v }))}
                hint="Off = observe only: marks are recorded but Campaign ip_class rules and Flow proxy/ip_class filters do not act. On = those rules can 404, redirect or route traffic."
              >
                Apply IP class to Campaign lists and Flow filters
              </CheckLine>
            </CheckCard>
            <div>
              <div className="mb-1 text-xs text-[var(--tc-text-muted)]">Classes counted as proxy</div>
              <div className="flex flex-wrap gap-4 text-sm text-[var(--tc-text)]">
                {(["tor", "vpn", "hosting", "abuse"] as const).map((value) => (
                  <label key={value} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={rep.proxyClasses.includes(value)}
                      onChange={(e) =>
                        setRep((current) => {
                          const next = e.target.checked
                            ? [...current.proxyClasses, value]
                            : current.proxyClasses.filter((item) => item !== value);
                          // 至少保留一类；清空会让后端校验失败。
                          return { ...current, proxyClasses: next.length ? next : current.proxyClasses };
                        })
                      }
                    />
                    {PROXY_CLASS_LABEL[value]}
                  </label>
                ))}
              </div>
            </div>
            <CheckCard>
              <CheckLine
                checked={rep.useTrustedLists}
                onChange={(v) => setRep((current) => ({ ...current, useTrustedLists: v }))}
                hint="Reuses the trusted IP/ASN lists from Bot settings; matches are classified clean with score 0."
              >
                Use trusted IP / ASN lists
              </CheckLine>
            </CheckCard>
          </div>

          <p className="text-xs text-[var(--tc-text-muted)]">
            Data: iplogs.com (CC BY 4.0), Tor Project, cloud providers (AWS, Google Cloud, Cloudflare, DigitalOcean,
            Oracle, Fastly), FireHOL, Spamhaus.
          </p>
        </div>
      )}
    </SettingsShell>
  );
}
