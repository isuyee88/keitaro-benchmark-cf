// #899 Phase 4：桌面端（0ms JS 预载 + 80ms 悬停防抖 API 预取 + Tab 聚焦）与移动端（pointerdown 预载预取）引擎。
import { rangeSinceIso } from "../components/DateRange";
import { getToken } from "./auth";
import { fetchClicks } from "./clicks";
import { fetchConversions } from "./conversions";
import { getEntity, listEntitiesPage, type EntityName } from "./entities";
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

export function prefetchRouteData(to: string): void {
  if (!shouldPrefetchData()) return;
  const pathname = to.split("?")[0]?.split("#")[0] ?? "/";
  if (pathname === "/reports/clicks") {
    const sinceIso = rangeSinceIso({ kind: "preset", key: "24h" });
    void queryClient
      .prefetchQuery({
        queryKey: ["clicks", sinceIso, undefined, [], 25, undefined, 0, null],
        queryFn: () => fetchClicks({ sinceIso, filters: [], limit: 25 }),
        staleTime: PREFETCH_STALE_MS,
      })
      .catch(() => {});
    return;
  }
  if (pathname === "/reports/conversions") {
    const sinceIso = rangeSinceIso({ kind: "preset", key: "24h" });
    void queryClient
      .prefetchQuery({
        queryKey: ["conversions", sinceIso, undefined, [], 25, undefined, 0, null],
        queryFn: () => fetchConversions({ sinceIso, filters: [], limit: 25 }),
        staleTime: PREFETCH_STALE_MS,
      })
      .catch(() => {});
    return;
  }
  if (pathname === "/trends" || pathname === "/reports/trends") {
    const sinceIso = rangeSinceIso({ kind: "preset", key: "30d" });
    void queryClient
      .prefetchQuery({
        queryKey: ["trends", "day", sinceIso, undefined, {}],
        queryFn: () => fetchTimeSeriesReportPage("day", sinceIso, { metrics: true }),
        staleTime: PREFETCH_STALE_MS,
      })
      .catch(() => {});
    return;
  }
  const seg = pathname.slice(1);
  if (ENTITY_PATHS.has(seg)) {
    const entity = seg as EntityName;
    void queryClient
      .prefetchQuery({
        queryKey: ["prefetch-entity-list", entity],
        queryFn: () => listEntitiesPage(entity, { limit: 25, offset: 0 }),
        staleTime: PREFETCH_STALE_MS,
      })
      .catch(() => {});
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
