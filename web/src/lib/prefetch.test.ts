import { afterEach, describe, expect, it, vi } from "vitest";
import { rangeBounds } from "../components/DateRange";
import {
  createPrefetchHandlers,
  dashboardDefaultQueryKeys,
  prefetchEntityDetail,
  prefetchRouteData,
  resetPrefetchChunksForTest,
  shouldPrefetchData,
} from "./prefetch";
import { queryClient } from "./query";
import { sessionIdentity } from "./use-me";

vi.mock("./query", () => ({
  queryClient: { prefetchQuery: vi.fn(() => Promise.resolve(undefined)) },
}));
vi.mock("../pages/EntityEditor", () => ({ default: () => null }));

const prefetchCalls = () =>
  (queryClient.prefetchQuery as unknown as { mock: { calls: Array<[{ queryKey: readonly unknown[] }]> } }).mock.calls;
const prefetchKeys = () => prefetchCalls().map(([option]) => option.queryKey);

function stubSession(token = "tok") {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === "admin.token" ? token : null),
    setItem: () => {},
    removeItem: () => {},
  });
  vi.stubGlobal("navigator", { connection: { saveData: false, effectiveType: "4g" } });
}

/** 页面默认 EntityListKeyParams 的独立期望值；不借用生产默认构造函数，避免同义反复。 */
function expectedEntityParams(overrides: Record<string, unknown> = {}) {
  return {
    search: undefined,
    state: undefined,
    group: undefined,
    source: undefined,
    network: undefined,
    landing: undefined,
    clicks: undefined,
    favourite: undefined,
    sort: "created_at",
    order: "desc",
    sinceIso: undefined,
    untilIso: undefined,
    page: 0,
    pageSize: 25,
    ...overrides,
  };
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

describe("prefetchRouteData alignment", () => {
  const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);

  it("does not prefetch per-mount log windows as orphan keys", () => {
    stubSession();
    for (const route of ["/reports/clicks", "/reports/conversions", "/maintenance/logs"]) {
      prefetchRouteData(route);
    }
    expect(prefetchCalls()).toHaveLength(0);
  });

  it("prefetches entity lists with the exact Mantine default key and session identity", () => {
    stubSession();
    const identity = sessionIdentity();
    prefetchRouteData("/campaigns");
    prefetchRouteData("/offers");
    prefetchRouteData("/flows");
    expect(prefetchKeys()).toEqual(
      expect.arrayContaining([
        ["entities", "campaigns", "mantine", expectedEntityParams({ flowCounts: false, identity })],
        ["entities", "offers", "mantine", expectedEntityParams({ pageSize: 250, identity })],
        ["entities", "flows", "mantine", expectedEntityParams()],
      ]),
    );
    expect(prefetchKeys().some((key) => key[0] === "prefetch-entity-list")).toBe(false);
  });

  it("keeps deterministic first-screen keys for dashboard, trends and s2s", () => {
    stubSession();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    prefetchRouteData("/");
    prefetchRouteData("/trends");
    prefetchRouteData("/maintenance/s2s-logs");
    const keys = prefetchKeys();
    expect(keys).toContainEqual(dashboardDefaultQueryKeys(NOW)[0]);
    expect(keys).toContainEqual([
      "s2s-logs",
      "queue",
      { since: "", until: "", entity_type: "", entity_id: "", state: "" },
      null,
    ]);
    expect(keys.some((key) => key[0] === "trends")).toBe(true);
  });

  it("entity detail prefetch uses the identity-qualified key for offers only", () => {
    stubSession();
    prefetchEntityDetail("offers", "o1");
    prefetchEntityDetail("flows", "f1");
    expect(prefetchKeys()).toEqual(
      expect.arrayContaining([
        ["entity", "offers", "o1", sessionIdentity()],
        ["entity", "flows", "f1"],
      ]),
    );
  });

  it("dashboard prefetch key still matches the Dashboard bootstrap key for the default 24h window", () => {
    const { since, until } = rangeBounds({ kind: "preset", key: "24h" }, NOW);
    const expectedBootstrap: unknown[] = [
      "dash",
      "bootstrap",
      since,
      until,
      "",
      "hour",
      "campaignId,landingId,offerId,sourceId",
      true,
      true,
      null,
    ];
    expect(dashboardDefaultQueryKeys(NOW)).toEqual([expectedBootstrap]);
  });
});
