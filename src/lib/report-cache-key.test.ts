import { describe, expect, it } from "vitest";
import { bucketCacheTimestamp, reportCacheKey } from "./report-cache-key";

describe("reportCacheKey timestamp bucketing (#977)", () => {
  it("aligns timestamps within the same minute to identical cache keys while preserving exact hour boundaries", async () => {
    const k1 = await reportCacheKey("timeseries", "production", [
      "hour",
      "2026-12-07T04:12:03.123Z",
      "2026-12-07T05:12:03.123Z",
    ]);
    const k2 = await reportCacheKey("timeseries", "production", [
      "hour",
      "2026-12-07T04:12:58.999Z",
      "2026-12-07T05:12:58.999Z",
    ]);
    expect(k1).toBe(k2);

    const k3 = await reportCacheKey("timeseries", "production", [
      "hour",
      "2026-12-07T04:13:00.000Z",
      "2026-12-07T05:13:00.000Z",
    ]);
    expect(k3).not.toBe(k1);

    expect(bucketCacheTimestamp("2026-12-07T00:00:00.000Z")).toBe("2026-12-07T00:00:00.000Z");
  });

  it("P1-f: includes bumped version prefix and differentiates keys by reportTimezone", async () => {
    const kShanghai = await reportCacheKey("timeseries", "production", [
      "day",
      "2026-12-07T00:00:00Z",
      "Asia/Shanghai",
    ]);
    const kNy = await reportCacheKey("timeseries", "production", ["day", "2026-12-07T00:00:00Z", "America/New_York"]);
    expect(kShanghai).toMatch(/^stats:v7:/);
    expect(kShanghai).not.toBe(kNy);
  });
});
