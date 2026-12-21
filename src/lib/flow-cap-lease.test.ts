import { describe, expect, it } from "vitest";
import {
  computeFlowCapLeaseGrant,
  FlowCapLeasePool,
  MAX_FLOW_CAP_LEASE_GRANT,
  MIN_FLOW_CAP_LEASE_GRANT,
} from "./flow-cap-lease";

describe("flow-cap-lease (#1780 DO-RM-3 Slice 4a)", () => {
  it("computes bounded lease grants with exact tail precision", () => {
    expect(computeFlowCapLeaseGrant(0)).toBe(0);
    expect(computeFlowCapLeaseGrant(-10)).toBe(0);
    expect(computeFlowCapLeaseGrant(3)).toBe(3);
    expect(computeFlowCapLeaseGrant(5)).toBe(MIN_FLOW_CAP_LEASE_GRANT);
    expect(computeFlowCapLeaseGrant(100)).toBe(10);
    expect(computeFlowCapLeaseGrant(2000)).toBe(MAX_FLOW_CAP_LEASE_GRANT);
  });

  it("consumes local leases until exhausted or expired and supports release", () => {
    const pool = new FlowCapLeasePool(4);
    const key = "camp1:flow1:rolling_24h";
    expect(pool.tryConsume(key, 1000)).toBe(false);

    pool.grant(key, 2, 5000, 1000);
    expect(pool.tryConsume(key, 2000)).toBe(true);
    expect(pool.release(key, 1, 2500)).toBe(true);
    expect(pool.tryConsume(key, 3000)).toBe(true);
    expect(pool.tryConsume(key, 3500)).toBe(true);
    expect(pool.tryConsume(key, 4000)).toBe(false);

    pool.grant(key, 5, 1000, 5000);
    expect(pool.tryConsume(key, 6000)).toBe(false);
    expect(pool.size).toBe(0);
  });

  it("enforces maxEntries cap and prefix invalidation", () => {
    const pool = new FlowCapLeasePool(2);
    pool.grant("c1:f1:daily", 5, 10_000, 1000);
    pool.grant("c1:f2:daily", 5, 10_000, 1000);
    pool.grant("c2:f1:daily", 5, 10_000, 1000);

    expect(pool.size).toBe(2);
    expect(pool.tryConsume("c1:f1:daily", 2000)).toBe(false);
    expect(pool.invalidatePrefix("c1:")).toBe(1);
    expect(pool.size).toBe(1);
  });
});
