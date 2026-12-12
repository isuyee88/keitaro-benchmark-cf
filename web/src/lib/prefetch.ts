// #899 Phase 4：桌面端（0ms JS 预载 + 80ms 悬停防抖 API 预取 + Tab 聚焦）与移动端（pointerdown 预载预取）引擎。
// 快模式的命中前提 = 预取 queryKey 与页面 useQuery queryKey 逐字一致（TanStack Query 按 key 精确匹配）。
// 各页面默认首屏 key 的构建统一收敛到本文的 `*DefaultQueryKey*` 纯函数，prefetchRouteData 与测试共用，
// 避免「页面换 key 而预取没跟上」的失配回归（docs/frontend-perf-pattern.md）。
import { rangeBounds, rangeSinceIso } from "../components/DateRange";
import { getToken } from "./auth";
import { apiFetch } from "./api";
import { fetchClicks } from "./clicks";
import { fetchConversions } from "./conversions";
import { getEntity, listEntitiesPage, type EntityName } from "./entities";
import { fetchDashboardBootstrap } from "./dashboard-bootstrap";
import { DASHBOARD_PREFS_KEY, dashboardBootstrapQueryKey, parseDashboardPreferences } from "./dashboard-state";
import { logRangeBounds } from "./log-query";
import { queryClient } from "./query";
import { fetchTimeSeriesReportPage } from "./report";

const preloadedChunks = new Set<string>();
const PREFETCH_STALE_MS = 25_000;
const HOVER_INTENT_MS = 80;

type ConnectionInfo = { saveData?: boolean; effectiveType?: string };

export function shouldPrefetchData(): boolean {
  if (typeof navigator === "undefined") return false;
  const conn = (navigator as Navigator & { connection?: ConnectionInfo }).connection;
  if (conn?.saveData) return false;
  if (conn?.effectiveType === "2g" || conn?.effectiveType === "slow-2g") return false;
  return Boolean(getToken());
}

const ROUTE_CHUNK_LOADERS: Array<{ match: (path: string) => boolean; key: string; load: () => Promise<unknown> }> = [
  { match: (p) => p === "/", key: "dashboard", load: () => import("../pages/Dashboard") },
  { match: (p) => p === "/trends" || p === "/reports/trends", key: "trends", load: () => import("../pages/Trends") },
  { match: (p) => p === "/reports/create", key: "report-create", load: () => import("../pages/CreateReport") },
  { match: (p) => p === "/reports/clicks", key: "clicks", load: () => import("../pages/ClickLog") },
  { match: (p) => p === "/reports/conversions", key: "conversions", load: () => import("../pages/ConversionLog") },
  {
    match: (p) => /^\/(campaigns|offers|flows|landings|sources|networks|domains|groups)$/.test(p),
    key: "entity-list",
    load: () => import("../components/MantineEntityList"),
  },
  {
    match: (p) => /^\/(campaigns|offers|flows|landings|sources|networks|domains|groups)\//.test(p),
    key: "entity-editor",
    load: () => import("../pages/EntityEditor"),
  },
  {
    match: (p) => p === "/maintenance/logs",
    key: "maintenance-logs",
    load: () => import("../pages/maintenance/Logs"),
  },
  // /maintenance/s2s-logs 未注册为独立路由（S2SLogs 是 /maintenance/logs 的 S2S 页签），
  // 保留懒加载入口以便未来深链直达时同样走悬停预载。
  {
    match: (p) => p === "/maintenance/s2s-logs",
    key: "maintenance-s2s-logs",
    load: () => import("../pages/maintenance/Logs"),
  },
  { match: (p) => p === "/users", key: "users", load: () => import("../pages/Users") },
  { match: (p) => p.startsWith("/integrations"), key: "integrations", load: () => import("../pages/Integrations") },
  { match: (p) => p.startsWith("/settings"), key: "settings", load: () => import("../pages/settings/SettingsPage") },
];

export function preloadRouteChunk(to: string): void {
  const pathname = to.split("?")[0]?.split("#")[0] ?? "/";
  const entry = ROUTE_CHUNK_LOADERS.find((item) => item.match(pathname));
  if (!entry || preloadedChunks.has(entry.key)) return;
  preloadedChunks.add(entry.key);
  void entry.load().catch(() => preloadedChunks.delete(entry.key));
}

const ENTITY_PATHS = new Set<string>([
  "campaigns",
  "offers",
  "flows",
  "landings",
  "sources",
  "networks",
  "domains",
  "groups",
]);

/**
 * 汇集各路由「页面默认首屏」queryKey 的纯函数（now 可由测试固定）。
 * 这些即 prefetchRouteData 用来命中缓存的 key；页面使用同一批取值范围函数推导，
 * 使悬停预取与点击后页面取数落在同一 key（见 docs/frontend-perf-pattern.md）。
 *
 * 日志类页面（clicks/conversions）的 queryKey 尾部含每挂载随机的 `revision`（以及
 * conversions 的 contextSnapshotIso），无法在悬停时预知，故预取 key 只取到其确定性前缀
 * （页面 key.slice(0, len) === 预取 key）。
 */

/** ClickLog 首屏 key：范围同 use-log-query 默认 24h preset（logRangeBounds，非桶化）。 */
export function clicksDefaultQueryKey(now = Date.now()): readonly unknown[] {
  const { since, until } = logRangeBounds({ kind: "preset", key: "24h" }, now);
  return ["clicks", since, until, [], 25, undefined, 0, null];
}

/** ConversionLog 首屏 key：范围同 use-log-query 默认 7d preset（conversions 缺省 7d）。 */
export function conversionsDefaultQueryKey(now = Date.now()): readonly unknown[] {
  const { since, until } = logRangeBounds({ kind: "preset", key: "7d" }, now);
  return ["conversions", since, until, [], 25, undefined, 0, null];
}

/** S2SLogs 首屏 key：默认 queue 视图 + 空筛选 + 无游标（view=queue 时 query 默认启用）。 */
export function s2sLogsDefaultQueryKey(): readonly unknown[] {
  return ["s2s-logs", "queue", { since: "", until: "", entity_type: "", entity_id: "", state: "" }, null];
}

function readDashboardDefaultPrefs() {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(DASHBOARD_PREFS_KEY) : null;
    return parseDashboardPreferences(raw);
  } catch {
    return parseDashboardPreferences(null);
  }
}

/** Dashboard 首屏数据预取 key 集：与 Dashboard.tsx 共用同一 bootstrap queryKey（默认 24h + hour 桶）。 */
export function dashboardDefaultQueryKeys(now = Date.now()): Array<readonly unknown[]> {
  const { since, until } = rangeBounds({ kind: "preset", key: "24h" }, now);
  const prefs = readDashboardDefaultPrefs();
  const panelDims = prefs.panelColumns.length > 0 ? prefs.panels : [];
  return [
    dashboardBootstrapQueryKey({
      since,
      until,
      campaignId: "",
      bucket: "hour",
      panelDimsKey: panelDims.join(","),
      needSummary: prefs.metrics.length > 0,
      needRecent: prefs.recentColumns.length > 0,
      compareSinceIso: null,
    }),
  ];
}

export function prefetchRouteData(to: string): void {
  if (!shouldPrefetchData()) return;
  const pathname = to.split("?")[0]?.split("#")[0] ?? "/";
  const enqueue = (key: readonly unknown[], queryFn: () => unknown) =>
    void queryClient.prefetchQuery({ queryKey: key, queryFn, staleTime: PREFETCH_STALE_MS }).catch(() => {});
  if (pathname === "/") {
    // Phase 4：悬停预取直接复用单次 /api/dashboard/bootstrap，与 Dashboard.tsx 精确共享同一 queryKey。
    const { since, until } = rangeBounds({ kind: "preset", key: "24h" });
    const prefs = readDashboardDefaultPrefs();
    const panelDims = prefs.panelColumns.length > 0 ? prefs.panels : [];
    const needSummary = prefs.metrics.length > 0;
    const needRecent = prefs.recentColumns.length > 0;
    const key = dashboardBootstrapQueryKey({
      since,
      until,
      campaignId: "",
      bucket: "hour",
      panelDimsKey: panelDims.join(","),
      needSummary,
      needRecent,
      compareSinceIso: null,
    });
    enqueue(key, () =>
      fetchDashboardBootstrap({
        sinceIso: since,
        untilIso: until,
        bucket: "hour",
        dims: panelDims,
        includeSummary: needSummary,
        includeRecent: needRecent,
        recentLimit: 10,
        includeCampaigns: !queryClient.getQueryData?.(["dash", "campaigns"]),
        compareSinceIso: null,
      }),
    );
    return;
  }
  if (pathname === "/reports/clicks") {
    const key = clicksDefaultQueryKey();
    const since = key[1] as string;
    const until = key[2] as string | undefined;
    enqueue(key, () => fetchClicks({ sinceIso: since, untilIso: until, filters: [], limit: 25 }));
    return;
  }
  if (pathname === "/reports/conversions") {
    const key = conversionsDefaultQueryKey();
    const since = key[1] as string;
    const until = key[2] as string | undefined;
    enqueue(key, () => fetchConversions({ sinceIso: since, untilIso: until, filters: [], limit: 25 }));
    return;
  }
  if (pathname === "/maintenance/logs") {
    // 默认 Tab=System：rollup-status 与 system-admin-logs 共用同一窗口/游标/检索。
    // 二者 queryKey 中段含每挂载随机 window.revision，无法命中同一缓存条目；此分支仍按默认
    // System 查询发出预取，提前触发 API，缩短用户进入后的首字渲染等待（见 docs）。
    const revision = crypto.randomUUID();
    const untilIso = new Date().toISOString();
    const params = new URLSearchParams({ limit: "100", until_iso: untilIso });
    enqueue(["rollup-status", "maintenance", revision, 0, undefined, "", ""], () =>
      apiFetch<{ ok: true }>(`/api/admin/rollup/status?${params}`),
    );
    enqueue(["system-admin-logs", "maintenance", revision, 0, undefined, "", ""], () =>
      apiFetch<{ ok: true }>(`/api/admin/logs/system?${params}`),
    );
    return;
  }
  if (pathname === "/maintenance/s2s-logs") {
    enqueue(s2sLogsDefaultQueryKey(), () => apiFetch<{ ok: true }>(`/api/admin/logs/s2s/queue?limit=50`));
    return;
  }
  if (pathname === "/trends" || pathname === "/reports/trends") {
    const sinceIso = rangeSinceIso({ kind: "preset", key: "30d" });
    enqueue(["trends", "day", sinceIso, undefined, {}], () =>
      fetchTimeSeriesReportPage("day", sinceIso, { metrics: true }),
    );
    return;
  }
  const seg = pathname.slice(1);
  if (ENTITY_PATHS.has(seg)) {
    // 实体列表页（MantineEntityList）的 listQueryKey 深度依赖 URL 筛选/默认排序/identity 等
    // 运行时状态，无法在悬停时静态复现；offer 等页面当前数据量小、响应快，此处维持原
    // 预取（写入 ["prefetch-entity-list", entity]），不强行对齐（docs 已说明）。
    const entity = seg as EntityName;
    enqueue(["prefetch-entity-list", entity], () => listEntitiesPage(entity, { limit: 25, offset: 0 }));
  }
}

export function prefetchEntityDetail(entity: EntityName, id: string): void {
  preloadRouteChunk(`/${entity}/${id}`);
  if (!shouldPrefetchData() || !id) return;
  void queryClient
    .prefetchQuery({
      queryKey: ["entity", entity, id],
      queryFn: ({ signal }) => getEntity(entity, id, signal),
      staleTime: PREFETCH_STALE_MS,
    })
    .catch(() => {});
}

export function createPrefetchHandlers(onData?: () => void, onChunk?: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  return {
    onMouseEnter: () => {
      onChunk?.();
      if (!onData) return;
      clear();
      timer = setTimeout(() => {
        timer = undefined;
        onData();
      }, HOVER_INTENT_MS);
    },
    onMouseLeave: clear,
    onFocus: () => {
      onChunk?.();
      onData?.();
    },
    onPointerDown: () => {
      clear();
      onChunk?.();
      onData?.();
    },
  };
}

export function resetPrefetchChunksForTest(): void {
  preloadedChunks.clear();
}
