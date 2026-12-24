import { describe, expect, it, vi } from "vitest";
import type { FlowCapLeaseStore } from "./flow-cap-lease-d1";
import { createFlowCapLeaseGuard } from "./flow-cap-lease-guard";

function createFakeStore(initialLeased: number, capLimit: number) {
  let leased = initialLeased;
  const readLease = vi.fn(async () => ({
    leased_count: leased,
    cap_limit: capLimit,
    window_end_ms: 1_800_000_000_000,
  }));
  const tryIncrementLease = vi.fn(async (params: { grant: number; capLimit: number }) => {
    if (leased + params.grant > params.capLimit) return 0;
    leased += params.grant;
    return 1;
  });
  const store: FlowCapLeaseStore = { readLease, tryIncrementLease };
  return { store, readLease, tryIncrementLease, getLeased: () => leased };
}

describe("createFlowCapLeaseGuard (#1780 DO-RM-3 Slice 4e)", () => {
  it("refills once and serves subsequent clicks from isolate pool with zero store calls", async () => {
    const { store, readLease, tryIncrementLease } = createFakeStore(0, 100);
    const guard = createFlowCapLeaseGuard({ ttlMs: 10_000 });
    const nowMs = 1_799_999_000_000;

    const first = await guard.tryAdmitClick(store, {
      bucketKey: "cmp-1:flow-1:daily:2026-12-21",
      capLimit: 100,
      windowEndMs: 1_800_000_000_000,
      nowMs,
    });
    expect(first).toEqual({ admitted: true, source: "refill", granted: 10 });
    expect(readLease).toHaveBeenCalledTimes(1);
    expect(tryIncrementLease).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 9; i += 1) {
      const hit = await guard.tryAdmitClick(store, {
        bucketKey: "cmp-1:flow-1:daily:2026-12-21",
        capLimit: 100,
        windowEndMs: 1_800_000_000_000,
        nowMs: nowMs + i * 100,
      });
      expect(hit).toEqual({ admitted: true, source: "pool" });
    }
    expect(readLease).toHaveBeenCalledTimes(1);
    expect(tryIncrementLease).toHaveBeenCalledTimes(1);
  });

  it("memoizes exhausted buckets until windowEndMs to stop D1 storms", async () => {
    const { store, readLease, tryIncrementLease } = createFakeStore(50, 50);
    const guard = createFlowCapLeaseGuard();
    const nowMs = 1_799_999_000_000;

    const first = await guard.tryAdmitClick(store, {
      bucketKey: "cmp-1:flow-1:hourly:2026-12-21T04",
      capLimit: 50,
      windowEndMs: 1_799_999_060_000,
      nowMs,
    });
    expect(first).toEqual({ admitted: false, source: "exhausted" });
    expect(guard.isExhaustedMemoized("cmp-1:flow-1:hourly:2026-12-21T04", nowMs)).toBe(true);
    expect(readLease).toHaveBeenCalledTimes(1);
    expect(tryIncrementLease).not.toHaveBeenCalled();

    const second = await guard.tryAdmitClick(store, {
      bucketKey: "cmp-1:flow-1:hourly:2026-12-21T04",
      capLimit: 50,
      windowEndMs: 1_799_999_060_000,
      nowMs: nowMs + 10_000,
    });
    expect(second).toEqual({ admitted: false, source: "exhausted_memo" });
    expect(readLease).toHaveBeenCalledTimes(1);

    expect(guard.isExhaustedMemoized("cmp-1:flow-1:hourly:2026-12-21T04", 1_799_999_060_001)).toBe(false);
  });

  it("returns conflict when store repeatedly rejects concurrent writes", async () => {
    const store: FlowCapLeaseStore = {
      readLease: vi.fn(async () => ({
        leased_count: 0,
        cap_limit: 100,
        window_end_ms: 1_800_000_000_000,
      })),
      tryIncrementLease: vi.fn(async () => 0),
    };
    const guard = createFlowCapLeaseGuard();
    const res = await guard.tryAdmitClick(store, {
      bucketKey: "cmp-1:flow-1:daily:2026-12-21",
      capLimit: 100,
      windowEndMs: 1_800_000_000_000,
      maxRetries: 1,
    });
    expect(res).toEqual({ admitted: false, source: "conflict" });
  });

  it("refunds a click via releaseClick even when capLimit=1 emptied the pool entry (#1780)", async () => {
    const { store, readLease } = createFakeStore(0, 1);
    const guard = createFlowCapLeaseGuard({ ttlMs: 10_000 });
    const key = "cmp-1:flow-1:hourly:2026-12-21T05";
    const nowMs = 1_799_999_000_000;

    const first = await guard.tryAdmitClick(store, {
      bucketKey: key,
      capLimit: 1,
      windowEndMs: 1_800_000_000_000,
      nowMs,
    });
    expect(first).toEqual({ admitted: true, source: "refill", granted: 1 });
    expect(readLease).toHaveBeenCalledTimes(1);

    // Refund click back to isolate pool
    expect(guard.releaseClick(key, nowMs + 10)).toBe(true);

    // Re-admission must succeed from pool without touching D1 again
    const second = await guard.tryAdmitClick(store, {
      bucketKey: key,
      capLimit: 1,
      windowEndMs: 1_800_000_000_000,
      nowMs: nowMs + 20,
    });
    expect(second).toEqual({ admitted: true, source: "pool" });
    expect(readLease).toHaveBeenCalledTimes(1);
  });
});
