// GeoDbs.tsx —— Settings → Geo & IP DBs：数据库目录/状态（GET /api/admin/ip-dbs）+ 自动更新设置（PUT ip_dbs）。
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  IP_DB_SOURCES,
  normalizeIpDbSettings,
  type IpDbSettings,
  type IpDbSourceSetting,
} from "../../../../shared/ip-db-sources";
import { formatBytes } from "../../lib/exports";
import { fetchIpDbs, updateIpDbs, type IpDbCatalogEntry, type IpDbState } from "../../lib/settings";
import { CheckCard, CheckLine, SettingsRow, SettingsShell, UnitInput } from "./SettingsShell";

type Tab = "databases" | "settings";
type StatusKind = "ok" | "error" | "never" | "stale" | "disabled";

const CADENCE_DAYS: Record<string, number> = { daily: 1, weekly: 7, monthly: 30 };
const CADENCE_MS = 86_400_000;

const CADENCE_OPTIONS = ["daily", "weekly", "monthly"] as const;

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
  onSave,
  saving,
  saved,
  error,
}: {
  initial: IpDbSettings;
  onSave: (v: IpDbSettings) => void;
  saving: boolean;
  saved: boolean;
  error?: string | null;
}) {
  const qc = useQueryClient();
  const baseline = normalizeIpDbSettings(initial);
  const [tab, setTab] = useState<Tab>("databases");
  const [draft, setDraft] = useState<IpDbSettings>(baseline);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);

  const q = useQuery({ queryKey: ["ip-dbs"], queryFn: fetchIpDbs });

  const update = useMutation({
    mutationFn: (ids: string[] | undefined) => updateIpDbs(ids),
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
      onSave={() => onSave({ ...draft, sources: sourceOverrides(draft.sources) })}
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
            <table className="tc-table" data-testid="geo-dbs-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th className="w-[130px]">Status</th>
                  <th className="w-[150px]">Type</th>
                  <th className="w-[170px]">Updated</th>
                  <th className="w-[90px]">Size</th>
                  <th className="w-[100px]">Records</th>
                  <th className="w-[120px]">Actions</th>
                </tr>
              </thead>
              <tbody>
                {CLOUDFLARE_ROWS.map((r) => (
                  <tr key={r.name}>
                    <td>{r.name}</td>
                    <td className={r.statusClass}>{r.status}</td>
                    <td>{r.type}</td>
                    <td>{r.updated}</td>
                    <td>—</td>
                    <td>—</td>
                    <td />
                  </tr>
                ))}
                {catalog.map((entry) => {
                  const status = statusOf(entry, now);
                  const st = entry.state;
                  return (
                    <tr key={entry.id} data-testid={`ipdb-row-${entry.id}`}>
                      <td>
                        <div>{entry.name}</div>
                        <div className="text-xs text-[var(--tc-text-muted)]">{entry.attribution}</div>
                      </td>
                      <td className={STATUS_CLASS[status]}>{STATUS_LABEL[status]}</td>
                      <td>{KIND_LABEL[entry.kind]}</td>
                      <td>{formatUpdated(st.lastSuccessAt)}</td>
                      <td>{typeof st.bytes === "number" ? formatBytes(st.bytes) : "—"}</td>
                      <td>
                        {typeof st.records === "number" ? st.records.toLocaleString() : "—"}
                        {st.error?.startsWith("count:") ? (
                          <div className="text-xs text-[var(--tc-text-muted)]">record count unavailable</div>
                        ) : null}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="tc-btn"
                          onClick={() => update.mutate([entry.id])}
                          disabled={update.isPending}
                        >
                          {pendingId === entry.id ? "Updating…" : "Update"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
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

          <p className="text-xs text-[var(--tc-text-muted)]">
            Data: iplogs.com (CC BY 4.0), Tor Project, cloud providers (AWS, Google Cloud, Cloudflare, DigitalOcean,
            Oracle, Fastly), FireHOL, Spamhaus.
          </p>
        </div>
      )}
    </SettingsShell>
  );
}
