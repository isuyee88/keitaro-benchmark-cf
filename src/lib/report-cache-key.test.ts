import { describe, expect, it } from "vitest";
import { bucketCacheTimestamp, canonicalizeJsonValue, reportCacheKey, stableJsonHash } from "./report-cache-key";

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

  it("#977: canonicalizes plain object key order, omits undefined entries, and buckets nested timestamps", async () => {
    const kA = await reportCacheKey("report", "production", {
      filters: { country: "US", campaignId: 42, unused: undefined },
      range: { from: "2026-12-07T04:12:05.100Z", to: "2026-12-07T05:12:09.900Z" },
      tz: "UTC",
    });
    const kB = await reportCacheKey("report", "production", {
      tz: "UTC",
      range: { to: "2026-12-07T05:12:59.000Z", from: "2026-12-07T04:12:48.500Z" },
      filters: { campaignId: 42, country: "US" },
    });
    expect(kA).toBe(kB);

    const h1 = await stableJsonHash({ b: 2, a: 1, c: undefined });
    const h2 = await stableJsonHash({ a: 1, b: 2 });
    expect(h1).toBe(h2);
    expect(canonicalizeJsonValue({ z: [{ b: 1, a: 2 }], a: undefined })).toEqual({ z: [{ a: 2, b: 1 }] });
  });
});
