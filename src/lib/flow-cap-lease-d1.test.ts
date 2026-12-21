import { describe, expect, it, vi } from "vitest";
import {
  acquireFlowCapLease,
  FLOW_CAP_LEASE_ACQUIRE_SQL,
  FLOW_CAP_LEASE_READ_SQL,
  type FlowCapLeaseRow,
  type FlowCapLeaseStore,
  type FlowCapLeaseWriteParams,
} from "./flow-cap-lease-d1";

function createFakeStore(initial: FlowCapLeaseRow | null, conflictOnce = false) {
  let row = initial ? { ...initial } : null;
  let shouldConflict = conflictOnce;
  const writes: FlowCapLeaseWriteParams[] = [];

  const store: FlowCapLeaseStore = {
    async readLease() {
      return row ? { ...row } : null;
    },
    async tryIncrementLease(params) {
      writes.push(params);
      if (shouldConflict) {
        shouldConflict = false;
        return 0;
      }
      const current = row?.leased_count ?? 0;
      if (current + params.grant > params.capLimit) return 0;
      row = { leased_count: current + params.grant, cap_limit: params.capLimit, window_end_ms: params.windowEndMs };
      return 1;
    },
  };

  return { store, getRow: () => row, writes };
}

describe("acquireFlowCapLease (#1780 DO-RM-3 Slice 4c)", () => {
  it("exports canonical conditional SQL statements for src/infra/db/ facade wiring", () => {
    expect(FLOW_CAP_LEASE_READ_SQL).toContain("FROM flow_cap_leases WHERE bucket_key = ?");
    expect(FLOW_CAP_LEASE_ACQUIRE_SQL).toContain("ON CONFLICT(bucket_key) DO UPDATE");
    expect(FLOW_CAP_LEASE_ACQUIRE_SQL).toContain("<= excluded.cap_limit");
  });

  it("grants bounded proportional lease on an empty bucket", async () => {
    const { store, getRow } = createFakeStore(null);
    const result = await acquireFlowCapLease(store, {
      bucketKey: "cmp-1:flow-1:daily:2026-12-21",
      capLimit: 100,
      windowEndMs: 1_800_000_000_000,
      nowMs: 1_799_999_000_000,
    });

    expect(result).toEqual({
      granted: 10,
      exhausted: false,
      conflicted: false,
      remaining: 90,
    });
    expect(getRow()?.leased_count).toBe(10);
  });

  it("clamps tail grant to exact remaining quota when below minimum grant", async () => {
    const { store, getRow } = createFakeStore({
      leased_count: 97,
      cap_limit: 100,
      window_end_ms: 1_800_000_000_000,
    });
    const result = await acquireFlowCapLease(store, {
      bucketKey: "cmp-1:flow-1:daily:2026-12-21",
      capLimit: 100,
      windowEndMs: 1_800_000_000_000,
    });

    expect(result).toEqual({
      granted: 3,
      exhausted: false,
      conflicted: false,
      remaining: 0,
    });
    expect(getRow()?.leased_count).toBe(100);
  });

  it("returns exhausted without issuing writes when cap is already reached or non-positive", async () => {
    const { store, writes } = createFakeStore({
      leased_count: 50,
      cap_limit: 50,
      window_end_ms: 1_800_000_000_000,
    });

    const full = await acquireFlowCapLease(store, {
      bucketKey: "cmp-1:flow-1:hourly:2026-12-21T04",
      capLimit: 50,
      windowEndMs: 1_800_000_000_000,
    });
    expect(full).toEqual({ granted: 0, exhausted: true, conflicted: false, remaining: 0 });
    expect(writes).toHaveLength(0);

    const zeroCap = await acquireFlowCapLease(store, {
      bucketKey: "cmp-1:flow-1:hourly:2026-12-21T04",
      capLimit: 0,
      windowEndMs: 1_800_000_000_000,
    });
    expect(zeroCap).toEqual({ granted: 0, exhausted: true, conflicted: false, remaining: 0 });
  });

  it("retries once on concurrent write conflict and succeeds", async () => {
    const { store, writes } = createFakeStore(
      { leased_count: 20, cap_limit: 100, window_end_ms: 1_800_000_000_000 },
      true,
    );
    const result = await acquireFlowCapLease(store, {
      bucketKey: "cmp-1:flow-1:daily:2026-12-21",
      capLimit: 100,
      windowEndMs: 1_800_000_000_000,
      maxRetries: 1,
    });

    expect(writes).toHaveLength(2);
    expect(result).toEqual({
      granted: 8,
      exhausted: false,
      conflicted: false,
      remaining: 72,
    });
  });

  it("returns conflicted when retries are exhausted", async () => {
    const store: FlowCapLeaseStore = {
      readLease: vi.fn(async () => ({ leased_count: 0, cap_limit: 100, window_end_ms: 1_800_000_000_000 })),
      tryIncrementLease: vi.fn(async () => 0),
    };

    const result = await acquireFlowCapLease(store, {
      bucketKey: "cmp-1:flow-1:daily:2026-12-21",
      capLimit: 100,
      windowEndMs: 1_800_000_000_000,
      maxRetries: 1,
    });

    expect(result).toEqual({ granted: 0, exhausted: false, conflicted: true, remaining: 100 });
  });
});
