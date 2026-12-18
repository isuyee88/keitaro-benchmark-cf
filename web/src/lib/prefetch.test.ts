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
import { getEntity, listEntitiesPage } from "./entities";
import { sessionIdentity } from "./use-me";

vi.mock("./query", () => ({
  queryClient: {
    prefetchQuery: vi.fn(() => Promise.resolve(undefined)),
    getQueryData: vi.fn(),
  },
}));
vi.mock("../pages/EntityEditor", () => ({ default: () => null }));
vi.mock("./entities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./entities")>();
  return {
    ...actual,
    listEntitiesPage: vi.fn(async () => ({ rows: [], total: 0 })),
    getEntity: vi.fn(async () => ({ id: "prefetched" })),
  };
});

const prefetchCalls = () =>
  (
    queryClient.prefetchQuery as unknown as {
      mock: {
        calls: Array<[{ queryKey: readonly unknown[]; queryFn: (context?: { signal?: AbortSignal }) => unknown }]>;
      };
    }
  ).mock.calls;
const prefetchKeys = () => prefetchCalls().map(([option]) => option.queryKey);
const getQueryData = queryClient.getQueryData as unknown as {
  mockImplementation: (fn: (key: readonly unknown[]) => unknown) => void;
};
const listPageCalls = () =>
  (listEntitiesPage as unknown as { mock: { calls: Array<[string, Record<string, unknown>]> } }).mock.calls;

function stubSession(token = "tok", columns: Record<string, string> = {}) {
  const values: Record<string, string> = { "admin.token": token, ...columns };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values[key] ?? null,
    setItem: () => {},
    removeItem: () => {},
  });
  vi.stubGlobal("navigator", { connection: { saveData: false, effectiveType: "4g" } });
}

function allowOffersRead() {
  getQueryData.mockImplementation((key) =>
    Array.isArray(key) && key[0] === "session" && key[1] === "me"
      ? { sub: "u", iat: 0, exp: 0, role: "administrator" }
      : undefined,
  );
}

function denyOffersRead() {
  getQueryData.mockImplementation(() => undefined);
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
  denyOffersRead();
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
    allowOffersRead();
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

  it("skips offers prefetch until the session's read permission is cached", () => {
    stubSession();
    denyOffersRead();
    prefetchRouteData("/offers");
    expect(prefetchCalls()).toHaveLength(0);
  });

  it("skips entity list prefetch for query-string deep links", () => {
    stubSession();
    allowOffersRead();
    prefetchRouteData("/campaigns?state=active");
    prefetchRouteData("/offers?q=x");
    expect(prefetchCalls()).toHaveLength(0);
  });

  it("aligns campaigns flowCounts with stored column visibility and fires matching query params", async () => {
    stubSession("tok", {
      "entity.columns.campaigns.v1": JSON.stringify({
        order: ["name", "flows"],
        visible: ["name", "flows"],
        widths: {},
      }),
    });
    prefetchRouteData("/campaigns");
    expect(prefetchKeys()).toEqual([
      ["entities", "campaigns", "mantine", expectedEntityParams({ flowCounts: true, identity: sessionIdentity() })],
    ]);
    const option = prefetchCalls()[0][0];
    await option.queryFn();
    expect(listPageCalls()).toContainEqual([
      "campaigns",
      {
        limit: 25,
        offset: 0,
        sort: "created_at",
        order: "desc",
        includeCapacity: undefined,
        includeFlowCounts: true,
      },
    ]);
  });

  it("rejects an entity prefetch whose session changed after key capture", () => {
    stubSession("tok");
    allowOffersRead();
    prefetchRouteData("/offers");
    const option = prefetchCalls()[0][0];
    expect(option).toBeTruthy();
    stubSession("other-token");
    expect(() => option.queryFn()).toThrow("session changed before entity prefetch");
  });

  it("passes offers capacity in the prefetched list request", async () => {
    stubSession();
    allowOffersRead();
    prefetchRouteData("/offers");
    await prefetchCalls()[0][0].queryFn();
    expect(listPageCalls()).toContainEqual([
      "offers",
      {
        limit: 250,
        offset: 0,
        sort: "created_at",
        order: "desc",
        includeCapacity: true,
        includeFlowCounts: undefined,
      },
    ]);
  });

  it("keeps deterministic first-screen keys for dashboard, trends and s2s", () => {
    stubSession();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(NOW);
    try {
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
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("entity detail prefetch uses the identity-qualified key for offers only", () => {
    stubSession();
    allowOffersRead();
    prefetchEntityDetail("offers", "o1");
    prefetchEntityDetail("flows", "f1");
    expect(prefetchKeys()).toEqual(
      expect.arrayContaining([
        ["entity", "offers", "o1", sessionIdentity()],
        ["entity", "flows", "f1"],
      ]),
    );
  });

  it("skips offers detail prefetch without cached read permission", () => {
    stubSession();
    denyOffersRead();
    prefetchEntityDetail("offers", "o1");
    expect(prefetchCalls()).toHaveLength(0);
  });

  it("detail prefetch keeps the read guard in its queryFn", () => {
    stubSession();
    allowOffersRead();
    prefetchEntityDetail("offers", "o1");
    const option = prefetchCalls()[0][0];
    stubSession("other-token");
    expect(() => option.queryFn({ signal: new AbortController().signal })).toThrow("offers read permission required");
    expect(getEntity).not.toHaveBeenCalled();
  });

  it("dashboard prefetch key still matches the Dashboard bootstrap key for the default 24h window", () => {
    stubSession();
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
      sessionIdentity(),
    ];
    expect(dashboardDefaultQueryKeys(NOW)).toEqual([expectedBootstrap]);
  });
});
