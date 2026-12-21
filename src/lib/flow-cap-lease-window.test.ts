import { describe, expect, it } from "vitest";
import { resolveFlowCapWindowBucket } from "./flow-cap-lease-window";

const SAMPLE_MS = Date.UTC(2026, 11, 21, 14, 37, 12); // 2026-12-21T14:37:12Z

describe("flow-cap-lease-window (#1780 DO-RM-3 Slice 4b)", () => {
  it("computes deterministic UTC hourly buckets", () => {
    const bucket = resolveFlowCapWindowBucket("camp1", "flow1", "hourly", SAMPLE_MS);
    expect(bucket.bucketKey).toBe("camp1:flow1:hourly:2026-12-21T14");
    expect(bucket.windowStartMs).toBe(Date.UTC(2026, 11, 21, 14, 0, 0));
    expect(bucket.windowEndMs - bucket.windowStartMs).toBe(3_600_000);
  });

  it("computes deterministic UTC daily and rolling_24h buckets", () => {
    const daily = resolveFlowCapWindowBucket("camp1", "flow1", "daily", SAMPLE_MS);
    expect(daily.bucketKey).toBe("camp1:flow1:daily:2026-12-21");
    expect(daily.windowEndMs - daily.windowStartMs).toBe(86_400_000);

    const rolling = resolveFlowCapWindowBucket("camp1", "flow1", "rolling_24h", SAMPLE_MS);
    expect(rolling.bucketKey).toBe("camp1:flow1:rolling_24h:2026-12-21");
  });

  it("computes deterministic UTC monthly and lifetime buckets", () => {
    const monthly = resolveFlowCapWindowBucket("camp1", "flow1", "monthly", SAMPLE_MS);
    expect(monthly.bucketKey).toBe("camp1:flow1:monthly:2026-12");
    expect(monthly.windowStartMs).toBe(Date.UTC(2026, 11, 1));
    expect(monthly.windowEndMs).toBe(Date.UTC(2027, 0, 1));

    const lifetime = resolveFlowCapWindowBucket("camp1", "flow1", "lifetime", SAMPLE_MS);
    expect(lifetime.bucketKey).toBe("camp1:flow1:lifetime:all");
    expect(lifetime.windowStartMs).toBe(0);
    expect(lifetime.windowEndMs).toBe(Number.MAX_SAFE_INTEGER);
  });
});
