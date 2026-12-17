// #899 Phase 4：桌面端（0ms JS 预载 + 80ms 悬停防抖 API 预取 + Tab 聚焦）与移动端（pointerdown 预载预取）引擎。
// 快模式的命中前提 = 预取 queryKey 与页面 useQuery queryKey 逐字一致（TanStack Query 按 key 精确匹配）。
// 已收口键的构造统一来自 queryKeys 工厂（FE-P0a），无法在悬停时复现的日志窗口只预加载 chunk，
// 避免「页面换 key 而预取没跟上」的失配回归（docs/frontend-perf-pattern.md）。
import { rangeBounds, rangeSinceIso } from "../components/DateRange";
import { getToken } from "./auth";
import { apiFetch } from "./api";
import { getEntity, listEntitiesPage, type EntityName } from "./entities";
import { entityColumnVisible } from "./entity-columns";
import { defaultEntityListQueryParams } from "./entity-list-query";
import { fetchDashboardBootstrap } from "./dashboard-bootstrap";
import { alignDashboardScopeNow, DASHBOARD_PREFS_KEY, parseDashboardPreferences } from "./dashboard-state";
import { queryKeys } from "./query-keys";
import { queryClient } from "./query";
import { fetchTimeSeriesReportPage } from "./report";
import type { Me } from "./session";
import { canRead, sessionIdentity } from "./use-me";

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

function offersReadableFor(identity: string): boolean {
  const me = queryClient.getQueryData<Me>(queryKeys.session.me(identity));
  return Boolean(me && canRead(me, "offers"));
}

function enqueuePrefetch(key: readonly unknown[], queryFn: () => unknown) {
  void queryClient.prefetchQuery({ queryKey: key, queryFn, staleTime: PREFETCH_STALE_MS }).catch(() => {});
}

function prefetchEntityListRoute(entity: EntityName) {
  const sessionScoped = entity === "offers" || entity === "campaigns";
  const identity = sessionScoped ? sessionIdentity() : undefined;
  if (entity === "offers" && (!identity || !offersReadableFor(identity))) return;
  const flowsColumnVisible = entity === "campaigns" ? entityColumnVisible("campaigns", "flows") : false;
  const params = defaultEntityListQueryParams(entity, { identity, flowsColumnVisible });
  enqueuePrefetch(queryKeys.entities.list(entity, params), () => {
    if (sessionScoped && sessionIdentity() !== identity) throw new Error("session changed before entity prefetch");
    if (entity === "offers" && (!identity || !offersReadableFor(identity)))
      throw new Error("offers read permission required");
    return listEntitiesPage(entity, {
      limit: params.pageSize,
      offset: 0,
      sort: params.sort,
      order: params.order,
      includeCapacity: entity === "offers" ? true : undefined,
      includeFlowCounts: entity === "campaigns" && flowsColumnVisible ? true : undefined,
    });
  });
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
 * 日志类页面（clicks/conversions/maintenance）的 queryKey 含每挂载随机/观测快照，
 * 悬停时无法复现同一 observation，故只预加载 chunk，不写无人消费的孤儿数据键。
 */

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
  const { since, until } = rangeBounds({ kind: "preset", key: "24h" }, alignDashboardScopeNow(now));
  const prefs = readDashboardDefaultPrefs();
  const panelDims = prefs.panelColumns.length > 0 ? prefs.panels : [];
  return [
    queryKeys.dashboard.bootstrap({
      since,
      until,
      campaignId: "",
      bucket: "hour",
      panelDimsKey: panelDims.join(","),
      needSummary: prefs.metrics.length > 0,
      needRecent: prefs.recentColumns.length > 0,
      compareSinceIso: null,
      identity: sessionIdentity(),
    }),
  ];
}

export function prefetchRouteData(to: string): void {
  if (!shouldPrefetchData()) return;
  const pathAndQuery = to.split("#")[0] ?? "/";
  const pathname = pathAndQuery.split("?")[0] ?? "/";
  const hasQuery = pathAndQuery.includes("?");
  if (pathname === "/") {
    // Phase 4：悬停预取直接复用单次 /api/dashboard/bootstrap，与 Dashboard.tsx 精确共享同一 queryKey。
    const { since, until } = rangeBounds({ kind: "preset", key: "24h" }, alignDashboardScopeNow());
    const prefs = readDashboardDefaultPrefs();
    const panelDims = prefs.panelColumns.length > 0 ? prefs.panels : [];
    const needSummary = prefs.metrics.length > 0;
    const needRecent = prefs.recentColumns.length > 0;
    const identity = sessionIdentity();
    const key = queryKeys.dashboard.bootstrap({
      since,
      until,
      campaignId: "",
      bucket: "hour",
      panelDimsKey: panelDims.join(","),
      needSummary,
      needRecent,
      compareSinceIso: null,
      identity,
    });
    enqueuePrefetch(key, () =>
      fetchDashboardBootstrap({
        sinceIso: since,
        untilIso: until,
        bucket: "hour",
        dims: panelDims,
        includeSummary: needSummary,
        includeRecent: needRecent,
        recentLimit: 10,
        includeCampaigns: !queryClient.getQueryData?.(queryKeys.dashboard.campaigns(identity)),
        compareSinceIso: null,
      }),
    );
    return;
  }
  if (pathname === "/maintenance/s2s-logs") {
    enqueuePrefetch(queryKeys.logs.s2sDefault(), () => apiFetch<{ ok: true }>(`/api/admin/logs/s2s/queue?limit=50`));
    return;
  }
  if (pathname === "/trends" || pathname === "/reports/trends") {
    const sinceIso = rangeSinceIso({ kind: "preset", key: "30d" });
    enqueuePrefetch(["trends", "day", sinceIso, undefined, {}], () =>
      fetchTimeSeriesReportPage("day", sinceIso, { metrics: true }),
    );
    return;
  }
  const seg = pathname.slice(1);
  // 带筛选的深链无法在悬停时复现页面初始键；只预加载 chunk，避免写入错误筛选结果。
  if (ENTITY_PATHS.has(seg) && !hasQuery) prefetchEntityListRoute(seg as EntityName);
}

export function prefetchEntityDetail(entity: EntityName, id: string): void {
  preloadRouteChunk(`/${entity}/${id}`);
  if (!shouldPrefetchData() || !id) return;
  const identity = entity === "offers" ? sessionIdentity() : undefined;
  if (entity === "offers" && (!identity || !offersReadableFor(identity))) return;
  void queryClient
    .prefetchQuery({
      queryKey: queryKeys.entities.detail(entity, id, identity),
      queryFn: ({ signal }) => {
        if (entity === "offers" && (sessionIdentity() !== identity || !identity || !offersReadableFor(identity)))
          throw new Error("offers read permission required");
        return getEntity(entity, id, signal);
      },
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
