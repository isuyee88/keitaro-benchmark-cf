import { describe, expect, it } from "vitest";
import {
  configSelectorMemoMs,
  cronTaskTimeoutMs,
  notificationsCacheTtlSeconds,
  rangeHistoricalCacheTtlSeconds,
  rangeLiveCacheTtlSeconds,
  reportCacheBucketSeconds,
  reportCacheTtlSeconds,
  rollupFreshnessSloHours,
  rollupLookbackHours,
  statsCacheTtlSeconds,
} from "./env-tuning";

describe("env-tuning Worker runtime variable overrides", () => {
  it("returns safe defaults when env vars are unset, non-numeric, or out of bounds", () => {
    expect(configSelectorMemoMs({})).toBe(5_000);
    expect(configSelectorMemoMs({ CONFIG_SELECTOR_MEMO_MS: "invalid" })).toBe(5_000);
    expect(configSelectorMemoMs({ CONFIG_SELECTOR_MEMO_MS: "50" })).toBe(5_000); // below min 500
    expect(reportCacheTtlSeconds({})).toBe(120);
    expect(statsCacheTtlSeconds({})).toBe(60);
    expect(rangeLiveCacheTtlSeconds({})).toBe(300);
    expect(rangeHistoricalCacheTtlSeconds({})).toBe(3_600);
    expect(reportCacheBucketSeconds({})).toBe(60);
    expect(notificationsCacheTtlSeconds({})).toBe(30);
    expect(rollupFreshnessSloHours({})).toBe(3);
    expect(rollupLookbackHours({})).toBe(3);
    expect(cronTaskTimeoutMs({})).toBe(20_000);
  });

  it("honors valid Worker env overrides", () => {
    const env = {
      CONFIG_SELECTOR_MEMO_MS: "8000",
      REPORT_CACHE_TTL: "180",
      STATS_CACHE_TTL: "90",
      RANGE_LIVE_CACHE_TTL: "600",
      RANGE_HISTORICAL_CACHE_TTL: "7200",
      REPORT_CACHE_BUCKET_SEC: "120",
      NOTIFICATIONS_CACHE_TTL: "45",
      ROLLUP_FRESHNESS_SLO_HOURS: "6",
      ROLLUP_LOOKBACK_HOURS: "5",
      CRON_TASK_TIMEOUT_MS: "25000",
    };
    expect(configSelectorMemoMs(env)).toBe(8_000);
    expect(reportCacheTtlSeconds(env)).toBe(180);
    expect(statsCacheTtlSeconds(env)).toBe(90);
    expect(rangeLiveCacheTtlSeconds(env)).toBe(600);
    expect(rangeHistoricalCacheTtlSeconds(env)).toBe(7_200);
    expect(reportCacheBucketSeconds(env)).toBe(120);
    expect(notificationsCacheTtlSeconds(env)).toBe(45);
    expect(rollupFreshnessSloHours(env)).toBe(6);
    expect(rollupLookbackHours(env)).toBe(5);
    expect(cronTaskTimeoutMs(env)).toBe(25_000);
  });
});
