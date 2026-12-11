import { afterEach, describe, expect, it, vi } from "vitest";
import { rangeBounds } from "../components/DateRange";
import { logRangeBounds } from "./log-query";
import {
  clicksDefaultQueryKey,
  conversionsDefaultQueryKey,
  createPrefetchHandlers,
  dashboardDefaultQueryKeys,
  prefetchRouteData,
  resetPrefetchChunksForTest,
  s2sLogsDefaultQueryKey,
  shouldPrefetchData,
} from "./prefetch";
import { queryClient } from "./query";

vi.mock("./query", () => ({
  queryClient: { prefetchQuery: vi.fn(() => Promise.resolve(undefined)) },
}));

const prefetchCalls = () =>
  (queryClient.prefetchQuery as unknown as { mock: { calls: Array<[{ queryKey: readonly unknown[] }]> } }).mock.calls;

/** 断言：页面 useQuery key 的确定性前缀 === 预取 key（日志类尾部 revision 为每挂载随机值，无法预取）。 */
function expectPrefixMatch(pageKey: readonly unknown[], prefetchKey: readonly unknown[]) {
  expect(prefetchKey.length).toBeLessThanOrEqual(pageKey.length);
  expect(pageKey.slice(0, prefetchKey.length)).toEqual(prefetchKey);
}

afterEach(() => {
  resetPrefetchChunksForTest();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("prefetch engine (#899 Phase 4)", () => {
  it("respects Save-Data and 2g slow networks", () => {
    vi.stubGlobal("localStorage", { getItem: () => "tok" });
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    expect(shouldPrefetchData()).toBe(false);

    vi.stubGlobal("navigator", { connection: { saveData: false, effectiveType: "2g" } });
    expect(shouldPrefetchData()).toBe(false);

    vi.stubGlobal("navigator", { connection: { saveData: false, effectiveType: "4g" } });
    expect(shouldPrefetchData()).toBe(true);
  });

  it("debounces hover data prefetch by 80ms while firing chunk preload at 0ms and mobile pointerdown immediately", () => {
    vi.useFakeTimers();
    const onChunk = vi.fn();
    const onData = vi.fn();
    const handlers = createPrefetchHandlers(onData, onChunk);

    handlers.onMouseEnter();
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onData).not.toHaveBeenCalled();

    handlers.onMouseLeave();
    vi.advanceTimersByTime(100);
    expect(onData).not.toHaveBeenCalled();

    handlers.onMouseEnter();
    vi.advanceTimersByTime(80);
    expect(onData).toHaveBeenCalledTimes(1);

    handlers.onPointerDown();
    expect(onChunk).toHaveBeenCalledTimes(3);
    expect(onData).toHaveBeenCalledTimes(2);
  });
});

describe("query-key clustering: prefetch key ↦ page useQuery key (#899)", () => {
  const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);

  it("clicks log: prefetch key is the deterministic prefix of the page default key", () => {
    const { since, until } = logRangeBounds({ kind: "preset", key: "24h" }, NOW);
    // ClickLog.tsx: ["clicks", since, until, filters, pageSize, cursor, page, sort, log.revision]
    const pageKey: unknown[] = ["clicks", since, until, [], 25, undefined, 0, null, "per-mount-uuid"];
    expectPrefixMatch(pageKey, clicksDefaultQueryKey(NOW));
  });

  it("conversions log: prefetch key is the deterministic prefix of the page default key", () => {
    const { since, until } = logRangeBounds({ kind: "preset", key: "7d" }, NOW);
    const contextSnapshotIso = new Date(NOW).toISOString();
    // ConversionLog.tsx: ["conversions", since, until, filters, pageSize, cursor, page, sort, contextSnapshotIso, log.revision]
    const pageKey: unknown[] = [
      "conversions",
      since,
      until,
      [],
      25,
      undefined,
      0,
      null,
      contextSnapshotIso,
      "per-mount-uuid",
    ];
    expectPrefixMatch(pageKey, conversionsDefaultQueryKey(NOW));
  });

  it("dashboard: prefetch keys equal Dashboard standalone query keys for a fixed default 24h window", () => {
    const { since, until } = rangeBounds({ kind: "preset", key: "24h" }, NOW);
    const campaignId = "";
    const pageSummary: unknown[] = ["dash", "summary", since, until, campaignId];
    const pageRecent: unknown[] = ["dash", "recent", since, until, campaignId];
    const [campaigns, summary, recent] = dashboardDefaultQueryKeys(NOW);
    expect(campaigns).toEqual(["dash", "campaigns"]); // 完全确定性 key，可命中
    expect(summary).toEqual(pageSummary);
    expect(recent).toEqual(pageRecent);
  });

  it("s2s logs: prefetch key equals S2SLogs default queue first-screen key", () => {
    const emptyFilters = { since: "", until: "", entity_type: "", entity_id: "", state: "" };
    const pageKey: unknown[] = ["s2s-logs", "queue", emptyFilters, null];
    expect(s2sLogsDefaultQueryKey()).toEqual(pageKey);
  });

  it("prefetchRouteData dispatches the aligned keys for each route (mapping table)", () => {
    vi.stubGlobal("localStorage", { getItem: () => "tok" });
    vi.stubGlobal("navigator", { connection: { saveData: false, effectiveType: "4g" } });
    vi.spyOn(Date, "now").mockReturnValue(NOW);

    const routes = [
      "/reports/clicks",
      "/reports/conversions",
      "/",
      "/maintenance/s2s-logs",
      "/maintenance/logs",
      "/trends",
    ];
    for (const route of routes) {
      const before = prefetchCalls().length;
      prefetchRouteData(route);
      const added = prefetchCalls().slice(before);
      expect(added.length, `${route} should dispatch at least one prefetch`).toBeGreaterThan(0);
    }

    // clicks / conversions / s2s / dashboard-campaigns 逐字命中各自首屏默认 key。
    const keys = prefetchCalls().map(([opt]) => opt.queryKey);
    const { since, until } = rangeBounds({ kind: "preset", key: "24h" }, NOW);
    expect(keys).toContainEqual(clicksDefaultQueryKey(NOW));
    expect(keys).toContainEqual(conversionsDefaultQueryKey(NOW));
    expect(keys).toContainEqual(s2sLogsDefaultQueryKey());
    expect(keys).toContainEqual(["dash", "campaigns"]);
    expect(keys).toContainEqual(["dash", "summary", since, until, ""]);
    expect(keys).toContainEqual(["dash", "recent", since, until, ""]);
  });
});
