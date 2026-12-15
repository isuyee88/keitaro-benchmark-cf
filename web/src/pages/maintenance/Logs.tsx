// Logs.tsx —— Maintenance → Logs（System / Received postbacks / S2S / Traffic / SSL）。
// S2S task/attempt records have separate read-only views.
// Clean log：仅 System（D1 rollup_runs）可删；Received（D1 conversions）无清理入口，Traffic（AE）无删除 API（#14）。
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { fetchClicks } from "../../lib/clicks";
import { fetchConversions } from "../../lib/conversions";
import { apiFetch } from "../../lib/api";
import { queryKeys } from "../../lib/query-keys";
import { fmtDateTime } from "../../lib/report";
// #298：真实分支 → 可读文本映射（纯函数），缺省显示 —，不虚构管线步骤。
import { receivedPostbackReason, trafficClickReason } from "../../lib/log-reasons";
import { deriveSystemLogView } from "../../lib/system-log-meta";
import type { DataTableColumn } from "mantine-datatable";
import Modal from "../../components/Modal";
import CursorPager from "../../components/CursorPager";
import TcDataTable from "../../components/TcDataTable";
import S2SLogs from "./S2SLogs";
import { useHelp } from "../../components/HelpPanel";

interface RollupRun {
  hour: string;
  rows: number;
  ok: boolean;
  error: string | null;
  updatedAt: string;
}

interface SystemAdminLog {
  id: number;
  category: string;
  entityType: string | null;
  entityId: string | null;
  action: string;
  method: string | null;
  url: string | null;
  status: number | null;
  error: string | null;
  metadata: string | null;
  createdAt: string;
}

/** #528：服务端检索输入去抖——连续输入只发一次请求。 */
function useDebouncedValue(value: string, ms = 300): string {
  const [debounced, setDebounced] = useState(value);
  if (value === "" && debounced !== "") setDebounced("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  // Clearing (including a tab switch) takes effect before any query can run.
  return value === "" ? value : debounced;
}

interface HistoryCursor {
  before: string;
  beforeId?: string | number;
  contextSnapshotIso?: string;
}
const newWindow = () => ({
  snapshot: Date.now(),
  revision: crypto.randomUUID(),
  page: 0,
  cursors: [undefined] as Array<HistoryCursor | undefined>,
});

interface LogRow {
  ts: string;
  level: string;
  context: string;
  message: string;
  /** #298：实际管线分支的可读文本；无对应分支信息时为 null（显示 —）。 */
  reason: string | null;
  conversionId?: string;
  clickId?: string;
  requestUrl?: string;
  destinationUrl?: string;
  retryLabel?: string;
  retryTone?: "ok" | "error" | "warn" | "muted";
  detail?: SystemAdminLog | null;
}

const KNOWN_SYSTEM_CATEGORIES = [
  "postback",
  "s2s",
  "rollup",
  "click_404",
  "click_blocked",
  "cron",
  "maintenance",
  "auth",
  "capi",
  "alarm",
  "ipdb",
  "settings",
  "user",
  "privacy",
  "optimizer",
  "sync",
] as const;

const KNOWN_POSTBACK_ACTIONS = [
  "inbound_ok",
  "inbound_rejected",
  "ignored",
  "inbound_error",
  "outbound_fetch",
] as const;

function formatMetadataJson(raw: string | null): string {
  if (!raw) return "—";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/** Received conversion states, not outbound HTTP delivery results. */
interface LogSummary {
  total: number;
  success: number;
  failed: number;
}

const EMPTY_SUMMARY: LogSummary = { total: 0, success: 0, failed: 0 };

const TABS = ["System", "Received postbacks", "S2S postbacks", "Traffic log", "SSL"] as const;
type Tab = (typeof TABS)[number];

/** Clean log 的服务端 scope；S2S 保留独立记录，无清理入口。 */
const CLEAN_SCOPE: Partial<Record<Tab, "system" | "postbacks" | "traffic">> = {
  System: "system",
  "Received postbacks": "postbacks",
  "Traffic log": "traffic",
};

/** 清理截止时间：默认保留最近 7 天，不限制历史只读列表的可达性。 */
function defaultCutoff(): string {
  return new Date(Date.now() - 7 * 24 * 3600_000).toISOString().slice(0, 10);
}

export default function Logs() {
  const help = useHelp();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab") as Tab | null;
  const tab: Tab = rawTab && (TABS as readonly string[]).includes(rawTab) ? rawTab : "System";
  const [search, setSearch] = useState(() => searchParams.get("q") ?? "");
  const rawLevel = searchParams.get("level");
  const level: "" | "ok" | "error" = rawLevel === "ok" || rawLevel === "error" ? rawLevel : "";
  const category = searchParams.get("category") ?? "";
  const action = searchParams.get("action") ?? "";

  const updateUrlParams = (patch: Record<string, string | null>) => {
    setSearchParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(patch)) {
          if (!v) p.delete(k);
          else p.set(k, v);
        }
        return p;
      },
      { replace: true },
    );
  };
  const setTab = (next: Tab) =>
    updateUrlParams({
      tab: next === "System" ? null : next,
      q: null,
      level: null,
      category: null,
      action: null,
      view: null,
    });
  const setLevel = (next: "" | "ok" | "error") => updateUrlParams({ level: next || null });
  const setCategory = (next: string) =>
    updateUrlParams({ category: next || null, action: next !== "" && next !== "postback" ? null : action || null });
  const setAction = (next: string) => updateUrlParams({ action: next || null });
  const [selectedDetail, setSelectedDetail] = useState<SystemAdminLog | null>(null);
  const [window, setWindow] = useState(newWindow);
  // #528：检索下沉到服务端——跨页命中历史记录，而不是只过滤已加载的一页。
  const query = useDebouncedValue(search.trim());
  // 检索条件变化即回到结果第一页；否则会停在新结果集的第 N 页。
  // 用渲染期重置（React 官方 "adjusting state when props change"），避免 effect 内同步 setState 的级联渲染。
  const [prevSearch, setPrevSearch] = useState({ query, level, category, action });
  if (
    prevSearch.query !== query ||
    prevSearch.level !== level ||
    prevSearch.category !== category ||
    prevSearch.action !== action
  ) {
    setPrevSearch({ query, level, category, action });
    setWindow(newWindow());
  }
  const [cleanOpen, setCleanOpen] = useState(false);
  const [cutoff, setCutoff] = useState(defaultCutoff);
  const [cleaning, setCleaning] = useState(false);
  const [cleanResult, setCleanResult] = useState<string | null>(null);
  const [cleanError, setCleanError] = useState<string | null>(null);
  const qc = useQueryClient();
  const cursor = window.cursors[window.page];
  const untilIso = new Date(window.snapshot).toISOString();
  const sinceIso = new Date(window.snapshot - 7 * 24 * 3600_000).toISOString();
  const pageSize = 100;
  const rollupParams = new URLSearchParams({ limit: String(pageSize), until_iso: untilIso });
  if (cursor) rollupParams.set("before", cursor.before);
  if (query) rollupParams.set("q", query);
  if (level) rollupParams.set("level", level);

  const systemParams = new URLSearchParams(rollupParams);
  if (category && category !== "rollup") systemParams.set("category", category);
  if (action) systemParams.set("action", action);

  const rollupEnabled = tab === "System" && (category === "" || category === "rollup") && !action;
  const systemAdminEnabled = tab === "System" && category !== "rollup";

  const rollup = useQuery({
    queryKey: queryKeys.logs.maintenance.rollupStatus(window.revision, window.page, cursor, query, level),
    queryFn: ({ signal }) =>
      apiFetch<{ ok: true; runs: RollupRun[]; next_before?: string | null }>(
        `/api/admin/rollup/status?${rollupParams}`,
        { signal },
      ),
    retry: false,
    enabled: rollupEnabled,
  });
  const systemAdminLogs = useQuery({
    queryKey: queryKeys.logs.maintenance.systemAdminLogs(
      window.revision,
      window.page,
      cursor,
      query,
      level,
      category,
      action,
    ),
    queryFn: ({ signal }) =>
      apiFetch<{ ok: true; logs: SystemAdminLog[]; categories?: string[]; next_before?: string | null }>(
        `/api/admin/logs/system?${systemParams}`,
        { signal },
      ),
    retry: false,
    enabled: systemAdminEnabled,
  });

  const availableCategories = useMemo(() => {
    const merged = new Set<string>(KNOWN_SYSTEM_CATEGORIES);
    for (const c of systemAdminLogs.data?.categories ?? []) merged.add(c);
    return [...merged];
  }, [systemAdminLogs.data?.categories]);
  const conversions = useQuery({
    queryKey: queryKeys.logs.maintenance.receivedPostbacks(window.revision, window.page, cursor, query),
    queryFn: () =>
      fetchConversions({
        sinceIso,
        untilIso,
        limit: 100,
        idSearch: query || undefined,
        cursor: cursor ? { before: cursor.before, beforeId: Number(cursor.beforeId) || undefined } : undefined,
        contextSnapshotIso: cursor?.contextSnapshotIso,
      }),
    retry: false,
    enabled: tab === "Received postbacks",
  });
  const clicks = useQuery({
    queryKey: queryKeys.logs.maintenance.traffic(window.revision, window.page, cursor, query),
    queryFn: () =>
      fetchClicks({
        sinceIso,
        untilIso,
        limit: 100,
        idSearch: query || undefined,
        cursor: cursor
          ? { before: cursor.before, beforeId: cursor.beforeId === undefined ? undefined : String(cursor.beforeId) }
          : undefined,
      }),
    retry: false,
    enabled: tab === "Traffic log",
  });

  const rows = useMemo<LogRow[]>(() => {
    if (tab === "System") {
      const rollupRows: LogRow[] = rollupEnabled
        ? (rollup.data?.runs ?? []).map((r) => ({
            ts: r.updatedAt,
            level: r.ok ? "OK" : "ERROR",
            context: "rollup",
            message: `${r.hour} · ${r.rows} rows${r.error ? ` · ${r.error}` : ""}`,
            reason: null,
            detail: null,
          }))
        : [];
      const adminRows: LogRow[] = systemAdminEnabled
        ? (systemAdminLogs.data?.logs ?? []).map((l) => {
            const isErr = (l.status !== null && l.status >= 400) || Boolean(l.error);
            const ctx = l.entityId ? `${l.category}:${l.entityId}` : l.category;
            const msgParts = [l.method, l.action, l.status != null ? `HTTP ${l.status}` : null].filter(Boolean);
            const view = deriveSystemLogView(l);
            return {
              ts: l.createdAt,
              level: isErr ? "ERROR" : "OK",
              context: ctx,
              message: msgParts.join(" · "),
              reason: l.error,
              conversionId: view.conversionId,
              clickId: view.clickId,
              requestUrl: view.requestUrl,
              destinationUrl: view.destinationUrl,
              retryLabel: view.retryLabel,
              retryTone: view.retryTone,
              detail: l,
            };
          })
        : [];
      return [...adminRows, ...rollupRows].sort((a, b) => (b.ts > a.ts ? 1 : b.ts < a.ts ? -1 : 0));
    }
    if (tab === "Received postbacks") {
      return (conversions.data?.rows ?? []).map((r) => ({
        ts: r.createdAt,
        level: r.status === "rejected" ? "REJECTED" : "APPROVED",
        context: "postback",
        message: `${r.conversionId} · click ${r.clickId} · ${r.revenue} revenue`,
        reason: receivedPostbackReason({ status: r.status, conversionType: r.conversionType, statusRaw: r.statusRaw }),
      }));
    }
    if (tab === "Traffic log") {
      return (clicks.data?.rows ?? []).map((r) => ({
        ts: r.ts,
        level: r.isBot ? "BOT" : "CLICK",
        context: r.campaignId || "—",
        message: `${r.clickId} · ${r.country ?? "—"} · ${r.device ?? "—"} · offer ${r.offerId ?? "—"}`,
        reason: trafficClickReason({ isBot: r.isBot, offerId: r.offerId }),
      }));
    }
    if (tab === "SSL") {
      return [
        {
          ts: new Date().toISOString(),
          level: "OK",
          context: "cloudflare",
          message: "TLS certificate and renewal are managed by Cloudflare for the custom domain.",
          reason: null,
        },
      ];
    }
    return [];
  }, [tab, rollupEnabled, systemAdminEnabled, rollup.data, systemAdminLogs.data, conversions.data, clicks.data]);

  // 三个数据 tab 的检索已在服务端完成（跨页）；SSL 是单条静态说明，仍按输入本地过滤。
  const filtered = useMemo(() => {
    if (tab !== "SSL") return rows;
    const t = search.trim().toLowerCase();
    return t ? rows.filter((r) => `${r.ts} ${r.level} ${r.context} ${r.message}`.toLowerCase().includes(t)) : rows;
  }, [rows, search, tab]);

  // Received postbacks summarize conversion states in the loaded, filtered rows.
  const summary = useMemo<LogSummary>(() => {
    if (tab !== "Received postbacks") return EMPTY_SUMMARY;
    const success = filtered.filter((r) => r.level === "APPROVED").length;
    const failed = filtered.filter((r) => r.level === "REJECTED").length;
    return { total: filtered.length, success, failed };
  }, [tab, filtered]);
  const showSummary = tab === "Received postbacks" && conversions.isSuccess && !conversions.isError;

  const active =
    tab === "System"
      ? systemAdminEnabled
        ? systemAdminLogs
        : rollup
      : tab === "Received postbacks"
        ? conversions
        : tab === "Traffic log"
          ? clicks
          : null;
  const isFetching =
    tab === "System"
      ? (rollupEnabled && rollup.isFetching) || (systemAdminEnabled && systemAdminLogs.isFetching)
      : Boolean(active?.isFetching);
  const error =
    tab === "System"
      ? ((systemAdminEnabled ? systemAdminLogs.error : null) ?? (rollupEnabled ? rollup.error : null))
      : tab === "Received postbacks"
        ? conversions.error
        : tab === "Traffic log"
          ? clicks.error
          : null;
  const loading =
    tab === "System"
      ? (rollupEnabled && rollup.isLoading) || (systemAdminEnabled && systemAdminLogs.isLoading)
      : tab === "Received postbacks"
        ? conversions.isLoading
        : tab === "Traffic log"
          ? clicks.isLoading
          : false;

  const systemNextBefore = useMemo(() => {
    const candidates = [
      systemAdminEnabled ? systemAdminLogs.data?.next_before : null,
      rollupEnabled ? rollup.data?.next_before : null,
    ].filter((v): v is string => Boolean(v));
    if (candidates.length === 0) return null;
    return candidates.sort((a, b) => (a > b ? -1 : a < b ? 1 : 0))[0];
  }, [systemAdminEnabled, rollupEnabled, systemAdminLogs.data?.next_before, rollup.data?.next_before]);

  const nextCursor: HistoryCursor | undefined =
    tab === "System"
      ? systemNextBefore
        ? { before: systemNextBefore }
        : undefined
      : tab === "Received postbacks"
        ? conversions.data?.nextBefore
          ? {
              before: conversions.data.nextBefore,
              beforeId: conversions.data.nextBeforeId ?? undefined,
              contextSnapshotIso: conversions.data.contextSnapshotIso,
            }
          : undefined
        : tab === "Traffic log" && clicks.data?.nextBefore
          ? { before: clicks.data.nextBefore, beforeId: clicks.data.nextBeforeId ?? undefined }
          : undefined;
  const next = () => {
    if (!nextCursor || isFetching || error) return;
    setWindow((current) => ({
      ...current,
      page: current.page + 1,
      cursors: [...current.cursors.slice(0, current.page + 1), nextCursor],
    }));
  };
  const retryActive = () => {
    if (tab === "System") {
      if (systemAdminEnabled) void systemAdminLogs.refetch();
      if (rollupEnabled) void rollup.refetch();
    } else {
      void active?.refetch();
    }
  };

  const scope = CLEAN_SCOPE[tab];
  // 仅 System 支持清理；其余禁用并给出各自的 API 边界。
  const canClean = scope === "system";
  const cleanTitle = !scope
    ? `${tab} has no log store to clean`
    : canClean
      ? "Delete System log entries older than the chosen date"
      : scope === "postbacks"
        ? "Received conversion history has no clean API"
        : "Traffic log is stored in Analytics Engine and cannot be deleted; it expires by retention only";

  const clean = async () => {
    if (!scope) return;
    setCleaning(true);
    setCleanResult(null);
    setCleanError(null);
    try {
      const before = new Date(`${cutoff}T00:00:00.000Z`).toISOString();
      const res = await apiFetch<{ ok: true; deleted: number }>("/api/admin/logs/clean", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope, before }),
      });
      setCleanResult(`Deleted ${res.deleted} row(s) older than ${before.slice(0, 10)}.`);
      setCleanOpen(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["rollup-status"] }),
        qc.invalidateQueries({ queryKey: ["system-admin-logs"] }),
      ]);
    } catch (e) {
      setCleanError(`Clean failed: ${(e as Error).message}`);
    } finally {
      setCleaning(false);
    }
  };

  const selectedDetailView = selectedDetail ? deriveSystemLogView(selectedDetail) : null;

  return (
    <section data-testid="maintenance-logs">
      <header className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="page-title !mb-0">Logs</h1>
        <button
          type="button"
          className="tc-link inline-flex min-h-[44px] items-center gap-1 sm:min-h-0"
          onClick={() => help.open("logs")}
        >
          How to work with logs?
        </button>
      </header>

      <div
        role="tablist"
        aria-label="Log views"
        className="mb-4 flex flex-nowrap gap-4 overflow-x-auto border-b border-[var(--tc-border)] text-sm sm:flex-wrap sm:gap-6"
      >
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => {
              if (t !== tab) {
                setTab(t);
                setSearch("");
                setWindow(newWindow());
              }
            }}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-1 py-2.5 sm:pb-2 sm:pt-0 ${
              tab === t
                ? "border-[var(--tc-text)] font-medium text-[var(--tc-text)]"
                : "border-transparent text-[var(--tc-muted)]"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === "S2S postbacks" ? (
        <S2SLogs />
      ) : (
        <>
          {showSummary && (
            <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="logs-summary">
              {(
                [
                  { key: "total", label: "Total", value: summary.total },
                  { key: "approved", label: "Approved", value: summary.success },
                  { key: "rejected", label: "Rejected", value: summary.failed },
                ] as const
              ).map((c) => (
                <div
                  key={c.key}
                  className="border border-[var(--tc-border)] px-4 py-3"
                  data-testid={`logs-summary-${c.key}`}
                >
                  <div className="text-xs text-[var(--tc-muted)]">{c.label}</div>
                  <div className="mt-1 text-xl font-medium">{c.value}</div>
                </div>
              ))}
            </div>
          )}
          {showSummary && (
            <p className="mb-3 text-sm text-[var(--tc-muted)]">
              Conversion states in the loaded records for the current search. These are not outbound delivery results.
            </p>
          )}

          {active && (
            <p className="mb-3 text-sm text-[var(--tc-muted)] [overflow-wrap:anywhere]">
              {tab === "System"
                ? "Search runs on the server across hourly records before the current snapshot, not just this page."
                : tab === "SSL"
                  ? "Search applies to this entry only."
                  : "Search runs on the server and covers every record in the window, not just this page."}
              {tab === "System"
                ? " URL columns show the complete path/query with secret values masked. Hour or error text; newest first. ASCII letters ignore case; special characters match literally."
                : ` Seven-day window: ${sinceIso} to ${untilIso} (UTC, end excluded). ASCII letters ignore case; special characters match literally.`}
            </p>
          )}

          <div className="mb-3 flex flex-wrap items-center gap-2">
            <input
              aria-label="Log search"
              className="tc-input w-full sm:w-[320px]"
              placeholder={
                tab === "System"
                  ? "Search category, action, URL, subid, error, or metadata"
                  : tab === "SSL"
                    ? "Search"
                    : "Search by ID"
              }
              value={search}
              maxLength={64}
              onChange={(e) => setSearch(e.target.value)}
            />
            {tab === "System" && (
              <>
                <select
                  aria-label="Log category"
                  className="tc-select w-full sm:w-[160px]"
                  data-testid="logs-category"
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value);
                  }}
                >
                  <option value="">All categories</option>
                  {availableCategories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Log action"
                  className="tc-select w-full sm:w-[170px]"
                  data-testid="logs-action"
                  value={action}
                  onChange={(e) => setAction(e.target.value)}
                >
                  <option value="">All actions</option>
                  {KNOWN_POSTBACK_ACTIONS.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Log level"
                  className="tc-select w-full sm:w-[130px]"
                  data-testid="logs-level"
                  value={level}
                  onChange={(e) => setLevel(e.target.value as "" | "ok" | "error")}
                >
                  <option value="">All levels</option>
                  <option value="ok">OK</option>
                  <option value="error">Error</option>
                </select>
              </>
            )}
            <button type="button" className="tc-btn ml-auto" onClick={() => setWindow(newWindow())} disabled={!active}>
              Reload
            </button>
            <button
              type="button"
              className="tc-btn tc-btn-danger disabled:opacity-50"
              disabled={!canClean}
              title={cleanTitle}
              onClick={() => {
                setCleanResult(null);
                setCleanError(null);
                setCutoff(defaultCutoff());
                setCleanOpen(true);
              }}
            >
              Clean log
            </button>
          </div>

          {cleanResult && (
            <p role="status" className="mb-2 text-sm text-[var(--tc-muted)]" data-testid="clean-result">
              {cleanResult}
            </p>
          )}

          {cleanOpen && (
            <Modal title="Clean log" width={500} onClose={() => setCleanOpen(false)}>
              <p className="text-sm text-[var(--tc-muted)]">
                Delete System log entries (hourly rollup runs) older than the chosen date. This cannot be undone.
              </p>
              <label className="mt-4 block text-xs text-[var(--tc-muted)]" htmlFor="clean-cutoff">
                Delete entries before
              </label>
              <input
                id="clean-cutoff"
                type="date"
                className="tc-input mt-1 w-full"
                value={cutoff}
                onChange={(e) => setCutoff(e.target.value)}
              />
              {cleanError && (
                <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
                  {cleanError}
                </p>
              )}
              <div className="mt-5 flex justify-end gap-2">
                <button type="button" className="tc-btn" onClick={() => setCleanOpen(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="tc-btn tc-btn-danger disabled:opacity-50"
                  disabled={cleaning || !cutoff}
                  onClick={() => void clean()}
                >
                  {cleaning ? "Cleaning…" : "Delete"}
                </button>
              </div>
            </Modal>
          )}

          {error && (
            <p role="alert" className="mb-2 text-sm text-[var(--tc-neg)]">
              Load failed: {(error as Error).message}
              <button type="button" className="tc-btn ml-2" disabled={isFetching} onClick={retryActive}>
                Retry page
              </button>
            </p>
          )}

          <div data-testid="logs-table">
            <TcDataTable<LogRow>
              rows={filtered}
              getKey={(r) => (r.detail ? `admin-${r.detail.id}` : `${r.ts}-${r.level}-${r.context}-${r.message}`)}
              emptyText="No data"
              resizableColumns
              storeColumnsKey="logs.columns.v1"
              columnToggleKey="logs.columns-visible.v1"
              fetching={loading}
              // e2e（maintenance-pagination）以 role=cell 的 "No data" 区分空历史与失败首载：
              // 保留真实表格 cell 角色，并在 loading/error 时抑制空态渲染。
              emptyState={
                !loading && !error && filtered.length === 0 ? (
                  <table className="w-full">
                    <tbody>
                      <tr>
                        <td className="py-6 text-center text-[var(--tc-muted)]">{tab === "SSL" ? "" : "No data"}</td>
                      </tr>
                    </tbody>
                  </table>
                ) : (
                  <></>
                )
              }
              columns={
                [
                  {
                    accessor: "ts",
                    title: "Date and time",
                    width: 180,
                    render: (r) => (r.ts ? fmtDateTime(r.ts) : "—"),
                  },
                  {
                    accessor: "level",
                    title: "Level",
                    width: 90,
                    cellsClassName: (r) =>
                      r.level === "ERROR" || r.level === "REJECTED"
                        ? "text-[var(--tc-neg)] font-medium"
                        : "text-[var(--tc-muted)]",
                    render: (r) => r.level,
                  },
                  {
                    accessor: "reason",
                    title: "Reason",
                    width: 280,
                    cellsClassName: "[overflow-wrap:anywhere]",
                    // #298：实际管线分支原因；无分支信息显示 —。
                    render: (r) => r.reason ?? "—",
                  },
                  {
                    accessor: "context",
                    title: "Context",
                    width: 120,
                    cellsClassName: "[overflow-wrap:anywhere]",
                    render: (r) => r.context,
                  },
                  {
                    accessor: "conversionId",
                    title: "Conversion / Click",
                    width: 220,
                    cellsClassName: "[overflow-wrap:anywhere]",
                    render: (r) =>
                      r.conversionId && r.conversionId !== "—" ? (
                        <div className="whitespace-normal font-mono text-xs leading-4">
                          <div>conv: {r.conversionId}</div>
                          {r.clickId && r.clickId !== "—" && <div>click: {r.clickId}</div>}
                        </div>
                      ) : (
                        "—"
                      ),
                  },
                  {
                    accessor: "requestUrl",
                    title: "Request URL",
                    width: 280,
                    cellsClassName: "[overflow-wrap:anywhere] font-mono text-xs",
                    render: (r) => r.requestUrl ?? "—",
                  },
                  {
                    accessor: "destinationUrl",
                    title: "Destination URL",
                    width: 320,
                    cellsClassName: "[overflow-wrap:anywhere] font-mono text-xs whitespace-pre-line",
                    render: (r) => r.destinationUrl ?? "—",
                  },
                  {
                    accessor: "retryLabel",
                    title: "Retry / Delivery",
                    width: 220,
                    cellsClassName: (r) =>
                      [
                        "text-xs [overflow-wrap:anywhere] whitespace-normal",
                        r.retryTone === "ok"
                          ? "text-[var(--tc-success)]"
                          : r.retryTone === "error"
                            ? "text-[var(--tc-neg)]"
                            : r.retryTone === "warn"
                              ? "text-[var(--tc-warning-text)]"
                              : "text-[var(--tc-muted)]",
                      ].join(" "),
                    render: (r) => r.retryLabel ?? "—",
                  },
                  {
                    accessor: "message",
                    title: "Message",
                    cellsClassName: "text-[var(--tc-muted)] [overflow-wrap:anywhere]",
                    render: (r) => (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>{r.message}</span>
                        {r.detail && (r.detail.metadata || r.detail.url) && (
                          <button
                            type="button"
                            className="tc-link shrink-0 text-xs"
                            onClick={() => setSelectedDetail(r.detail ?? null)}
                          >
                            Details
                          </button>
                        )}
                      </div>
                    ),
                  },
                ] satisfies DataTableColumn<LogRow>[]
              }
            />
          </div>
          {selectedDetail && (
            <Modal
              title={`Log #${selectedDetail.id} · ${selectedDetail.category}`}
              width={800}
              onClose={() => setSelectedDetail(null)}
            >
              <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-[var(--tc-muted)]">Time</dt>
                  <dd>{fmtDateTime(selectedDetail.createdAt)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--tc-muted)]">Action</dt>
                  <dd>{selectedDetail.action}</dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--tc-muted)]">Method / Status</dt>
                  <dd>
                    {selectedDetail.method ?? "—"} / {selectedDetail.status ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--tc-muted)]">Entity</dt>
                  <dd>
                    {selectedDetail.entityType ? `${selectedDetail.entityType}:${selectedDetail.entityId ?? ""}` : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--tc-muted)]">Conversion ID</dt>
                  <dd className="break-all font-mono text-xs">{selectedDetailView?.conversionId ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--tc-muted)]">Click ID</dt>
                  <dd className="break-all font-mono text-xs">{selectedDetailView?.clickId ?? "—"}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs text-[var(--tc-muted)]">Retry / Delivery</dt>
                  <dd
                    className={
                      selectedDetailView?.retryTone === "ok"
                        ? "text-[var(--tc-success)]"
                        : selectedDetailView?.retryTone === "error"
                          ? "text-[var(--tc-neg)]"
                          : selectedDetailView?.retryTone === "warn"
                            ? "text-[var(--tc-warning-text)]"
                            : "text-[var(--tc-muted)]"
                    }
                  >
                    {selectedDetailView?.retryLabel ?? "—"}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs text-[var(--tc-muted)]">Request URL</dt>
                  <dd className="break-all font-mono text-xs">{selectedDetailView?.requestUrl ?? "—"}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-xs text-[var(--tc-muted)]">Destination URL</dt>
                  <dd className="whitespace-pre-line break-all font-mono text-xs">
                    {selectedDetailView?.destinationUrl ?? "—"}
                  </dd>
                </div>
                {selectedDetail.error && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs text-[var(--tc-muted)]">Error</dt>
                    <dd className="text-[var(--tc-neg)]">{selectedDetail.error}</dd>
                  </div>
                )}
                <div className="sm:col-span-2">
                  <dt className="text-xs text-[var(--tc-muted)]">Metadata</dt>
                  <pre className="mt-1 max-h-72 overflow-auto rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 font-mono text-xs">
                    {formatMetadataJson(selectedDetail.metadata)}
                  </pre>
                </div>
              </dl>
            </Modal>
          )}
          {active && (
            <nav aria-label="Log pages" className="mt-3 flex items-center gap-2">
              <CursorPager
                onPrevious={() => setWindow((current) => ({ ...current, page: Math.max(0, current.page - 1) }))}
                previousDisabled={window.page === 0 || isFetching}
                onNext={next}
                nextDisabled={!nextCursor || isFetching || !!error}
                textPrevious="Previous"
                textNext="Next"
                ariaPrevious="Previous log page"
                ariaNext="Next log page"
              />
              <span data-testid="logs-page-range" className="text-sm text-[var(--tc-muted)]">
                {!loading && !error && rows.length > 0
                  ? `${window.page * pageSize + 1}–${window.page * pageSize + rows.length}`
                  : ""}
              </span>
            </nav>
          )}
        </>
      )}
    </section>
  );
}
