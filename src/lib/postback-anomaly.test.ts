import { describe, expect, it } from "vitest";
import {
  evaluateHourlyConversionAnomaly,
  isCapiPlatformPaused,
  recordCapiDispatchOutcome,
  type CapiCircuitBreakerState,
} from "./postback-anomaly";

function createMemoryDb() {
  const store = new Map<string, string>();
  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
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
});
