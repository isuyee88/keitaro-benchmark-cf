import { describe, expect, it } from "vitest";
import {
  checkRecentHourlyConversionAnomalies,
  evaluateHourlyConversionAnomaly,
  isCapiPlatformPaused,
  isNetworkAnomalyPaused,
  recordCapiDispatchOutcome,
  recordNetworkAnomalyPauses,
  type CapiCircuitBreakerState,
} from "./postback-anomaly";

function createMemoryDb(
  conversionRows: Array<{
    network_id: string | null;
    currency?: string | null;
    conv_count: number;
    positive_revenue?: number;
    refund_amount?: number;
    total_revenue?: number;
  }> = [],
) {
  const store = new Map<string, string>();
  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async all<T>(): Promise<{ results: T[] }> {
              if (sql.includes("FROM conversions")) {
                return { results: conversionRows as unknown as T[] };
              }
              return { results: [] };
            },
            async first<T>(): Promise<T | null> {
              if (sql.includes("SELECT value FROM app_settings")) {
                const key = String(args[0] ?? "");
                const val = store.get(key);
                return (val ? { value: val } : null) as T | null;
              }
              return null;
            },
            async run() {
              if (sql.includes("INSERT INTO app_settings")) {
                const key = String(args[0] ?? "");
                const value = String(args[1] ?? "");
                store.set(key, value);
              }
              return { success: true };
            },
          };
        },
      };
    },
  } as unknown as Parameters<typeof recordCapiDispatchOutcome>[0];
}

describe("postback-anomaly (#1749 Phase 4)", () => {
  it("triggers on hourly conversion count spike", () => {
    const res = evaluateHourlyConversionAnomaly({
      networkId: "net-1",
      hourBucket: "2026-12-20T05",
      conversionCount: 250,
      revenueAmount: 100,
      spikeCountThreshold: 200,
      spikeRevenueThreshold: 5000,
    });
    expect(res.triggered).toBe(true);
    expect(res.reasons).toEqual(["conversion_count_spike"]);
  });

  it("triggers on hourly revenue spike and ignores negative refund amounts", () => {
    const refund = evaluateHourlyConversionAnomaly({
      networkId: "net-1",
      hourBucket: "2026-12-20T05",
      conversionCount: 5,
      revenueAmount: -12000,
    });
    expect(refund.triggered).toBe(false);
    expect(refund.reasons).toEqual([]);

    const spike = evaluateHourlyConversionAnomaly({
      networkId: "net-1",
      hourBucket: "2026-12-20T05",
      conversionCount: 5,
      revenueAmount: 6000,
      spikeRevenueThreshold: 5000,
    });
    expect(spike.triggered).toBe(true);
    expect(spike.reasons).toEqual(["revenue_spike"]);
  });

  it("trips CAPI circuit breaker after consecutive failures and clears on success", async () => {
    const db = createMemoryDb();
    const t0 = Date.UTC(2026, 11, 20, 5, 0, 0);

    const r1 = await recordCapiDispatchOutcome(db, "facebook", false, "500", t0, {
      failureThreshold: 3,
      cooldownMs: 60_000,
      consecutiveFailures: 0,
    });
    expect(r1.paused).toBe(false);

    const r3 = await recordCapiDispatchOutcome(db, "facebook", false, "500", t0 + 1000, {
      failureThreshold: 3,
      cooldownMs: 60_000,
      consecutiveFailures: 2,
    });
    expect(r3.paused).toBe(true);
    expect(isCapiPlatformPaused(r3.state, "facebook", t0 + 30_000)).toBe(true);
    expect(isCapiPlatformPaused(r3.state, "facebook", t0 + 70_000)).toBe(false);

    const recovered = await recordCapiDispatchOutcome(db, "facebook", true, undefined, t0 + 35_000);
    expect(recovered.paused).toBe(false);
    expect((recovered.state as CapiCircuitBreakerState).pausedPlatforms.facebook).toBeUndefined();
  });

  it("persists consecutive failure streaks across calls and checks hourly conversion anomalies", async () => {
    const db = createMemoryDb([
      { network_id: "net-spike", conv_count: 250, total_revenue: 1200 },
      { network_id: "net-refund", conv_count: 10, total_revenue: -9000 },
    ]);
    const t0 = Date.UTC(2026, 11, 20, 6, 5, 0);

    const a1 = await recordCapiDispatchOutcome(db, "tiktok", false, "502", t0);
    const a2 = await recordCapiDispatchOutcome(db, "tiktok", false, "502", t0 + 1000);
    const a3 = await recordCapiDispatchOutcome(db, "tiktok", false, "502", t0 + 2000);
    expect(a1.paused).toBe(false);
    expect(a2.paused).toBe(false);
    expect(a3.paused).toBe(true);
    expect(a3.consecutiveFailures).toBe(3);

    const anomalies = await checkRecentHourlyConversionAnomalies(db, t0);
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0].networkId).toBe("net-spike");
    expect(anomalies[0].hourBucket).toBe("2026-12-20T05");
  });

  it("separates currencies and refunds from positive revenue, and pauses anomalous networks (#1749)", async () => {
    const db = createMemoryDb([
      { network_id: "net-a", currency: "USD", conv_count: 10, positive_revenue: 6000, refund_amount: 5500 },
      { network_id: "net-a", currency: "JPY", conv_count: 5, positive_revenue: 1000, refund_amount: 0 },
    ]);
    const t0 = Date.UTC(2026, 11, 20, 7, 10, 0);
    const anomalies = await checkRecentHourlyConversionAnomalies(db, t0);
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0]).toMatchObject({
      networkId: "net-a",
      currency: "USD",
      revenueAmount: 6000,
      refundAmount: 5500,
    });

    const state = await recordNetworkAnomalyPauses(db, anomalies, t0, 60_000);
    expect(isNetworkAnomalyPaused(state, "net-a", t0 + 30_000)).toBe(true);
    expect(isNetworkAnomalyPaused(state, "net-a", t0 + 65_000)).toBe(false);
    expect(isNetworkAnomalyPaused(state, "net-other", t0 + 30_000)).toBe(false);
  });
});
