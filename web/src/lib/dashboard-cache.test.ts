import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { alignDashboardScopeNow, dashboardBootstrapQueryKey } from "./dashboard-state";
import { clearDashboardSessionCache, readDashboardSessionCache, writeDashboardSessionCache } from "./dashboard-cache";
import { rangeBounds } from "../components/DateRange";
import type { DashboardBootstrapResult } from "./dashboard-bootstrap";

const SAMPLE_BOOTSTRAP: Extract<DashboardBootstrapResult, { supported: true }> = {
  supported: true,
  summary: {
    ok: true,
    data: {
      since: "2026-12-17T00:00:00.000Z",
      clicks: 100,
      uniques: 80,
      conversions: 5,
      rejected: 0,
      cost: 20,
      revenue: 50,
      payout: 50,
      profit: 30,
      roi: 150,
      conversionRate: 5,
    },
  },
  series: {
    ok: true,
    data: {
      rows: [],
      conversionMetricsAvailable: true,
      coverageTruncated: false,
    },
  },
  panels: {},
};

function installMemorySessionStorage() {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
  vi.stubGlobal("sessionStorage", storage);
  return storage;
}

describe("Dashboard scope alignment & session SWR cache (#1651)", () => {
  beforeEach(() => {
    installMemorySessionStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("alignDashboardScopeNow stabilizes preset bounds within a 60s window across mounts", () => {
    const t1 = Date.parse("2026-12-17T10:15:02.123Z");
    const t2 = Date.parse("2026-12-17T10:15:58.987Z");
    const b1 = rangeBounds({ kind: "preset", key: "24h" }, alignDashboardScopeNow(t1));
    const b2 = rangeBounds({ kind: "preset", key: "24h" }, alignDashboardScopeNow(t2));
    expect(b1).toEqual(b2);

    const k1 = dashboardBootstrapQueryKey({
      since: b1.since,
      until: b1.until,
      campaignId: "",
      bucket: "hour",
      panelDimsKey: "campaignId",
      needSummary: true,
      needRecent: true,
      compareSinceIso: null,
      identity: "user-a",
    });
    const k2 = dashboardBootstrapQueryKey({
      since: b2.since,
      until: b2.until,
      campaignId: "",
      bucket: "hour",
      panelDimsKey: "campaignId",
      needSummary: true,
      needRecent: true,
      compareSinceIso: null,
      identity: "user-a",
    });
    expect(k1).toEqual(k2);
  });

  it("isolates session SWR cache by sessionIdentity and expires stale entries", () => {
    const now = 1_700_000_000_000;
    writeDashboardSessionCache("user-a", "scope-1", SAMPLE_BOOTSTRAP, now);

    expect(readDashboardSessionCache("user-a", "scope-1", now + 10_000)).toEqual(SAMPLE_BOOTSTRAP);
    expect(readDashboardSessionCache("user-b", "scope-1", now + 10_000)).toBeUndefined();
    expect(readDashboardSessionCache("", "scope-1", now + 10_000)).toBeUndefined();

    // Expired after 5 minutes
    expect(readDashboardSessionCache("user-a", "scope-1", now + 5 * 60_000 + 1)).toBeUndefined();
  });

  it("clearDashboardSessionCache removes only target identity or all entries", () => {
    const now = 1_700_000_000_000;
    writeDashboardSessionCache("user-a", "scope-1", SAMPLE_BOOTSTRAP, now);
    writeDashboardSessionCache("user-b", "scope-1", SAMPLE_BOOTSTRAP, now);

    clearDashboardSessionCache("user-a");
    expect(readDashboardSessionCache("user-a", "scope-1", now)).toBeUndefined();
    expect(readDashboardSessionCache("user-b", "scope-1", now)).toEqual(SAMPLE_BOOTSTRAP);

    clearDashboardSessionCache();
    expect(readDashboardSessionCache("user-b", "scope-1", now)).toBeUndefined();
  });
});
