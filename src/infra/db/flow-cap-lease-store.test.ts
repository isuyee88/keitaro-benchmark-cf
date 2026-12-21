import { describe, expect, it, vi } from "vitest";
import type { DbLike } from "./index";
import {
  createFlowCapLeaseD1Store,
  FLOW_CAP_LEASE_ACQUIRE_SQL,
  FLOW_CAP_LEASE_PURGE_EXPIRED_SQL,
  FLOW_CAP_LEASE_READ_SQL,
} from "./flow-cap-lease-store";

function createFakeDbLike() {
  const first = vi.fn().mockResolvedValue({
    leased_count: 10,
    cap_limit: 100,
    window_end_ms: 1_800_000_000_000,
  });
  const run = vi.fn().mockResolvedValue({ success: true, meta: { changes: 1 } });
  const bind = vi.fn().mockReturnValue({ first, run });
  const prepare = vi.fn().mockReturnValue({ bind, first, run });
  return {
    db: { prepare } as unknown as DbLike,
    prepare,
    bind,
    first,
    run,
  };
}

describe("createFlowCapLeaseD1Store (#1780 DO-RM-3 Slice 4d)", () => {
  it("reads a lease bucket via facade queryOne", async () => {
    const fake = createFakeDbLike();
    const store = createFlowCapLeaseD1Store(fake.db);
    const row = await store.readLease("cmp-1:flow-1:daily:2026-12-21");

    expect(fake.prepare).toHaveBeenCalledWith(FLOW_CAP_LEASE_READ_SQL);
    expect(fake.bind).toHaveBeenCalledWith("cmp-1:flow-1:daily:2026-12-21");
    expect(row).toEqual({
      leased_count: 10,
      cap_limit: 100,
      window_end_ms: 1_800_000_000_000,
    });
  });

  it("increments lease atomically via facade executeSql and returns change count", async () => {
    const fake = createFakeDbLike();
    const store = createFlowCapLeaseD1Store(fake.db);
    const changes = await store.tryIncrementLease({
      bucketKey: "cmp-1:flow-1:daily:2026-12-21",
      grant: 10,
      capLimit: 100,
      windowEndMs: 1_800_000_000_000,
      nowMs: 1_799_999_000_000,
    });

    expect(fake.prepare).toHaveBeenCalledWith(FLOW_CAP_LEASE_ACQUIRE_SQL);
    expect(fake.bind).toHaveBeenCalledWith(
      "cmp-1:flow-1:daily:2026-12-21",
      10,
      100,
      1_800_000_000_000,
      1_799_999_000_000,
    );
    expect(changes).toBe(1);
  });

  it("purges expired lease buckets via facade executeSql", async () => {
    const fake = createFakeDbLike();
    fake.run.mockResolvedValueOnce({ success: true, meta: { changes: 4 } });
    const store = createFlowCapLeaseD1Store(fake.db);
    const deleted = await store.purgeExpiredLeases(1_800_000_000_000);

    expect(fake.prepare).toHaveBeenCalledWith(FLOW_CAP_LEASE_PURGE_EXPIRED_SQL);
    expect(fake.bind).toHaveBeenCalledWith(1_800_000_000_000);
    expect(deleted).toBe(4);
  });
});
