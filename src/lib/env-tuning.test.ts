import { describe, expect, it } from "vitest";
import {
  capacityHighWatermarkTtlMs,
  clickRawContextMode,
  closedClicksCacheTtlSeconds,
  configSelectorMemoMs,
  contentKvCacheTtlSeconds,
  cronTaskTimeoutMs,
  flowCapExhaustedMemoMs,
  flowClickCountTtlMs,
  ipdbAsnMissingTtlMs,
  ipdbGenerationTtlMs,
  notificationsCacheTtlSeconds,
  outboundAttributionMode,
  rangeHistoricalCacheTtlSeconds,
  rangeLiveCacheTtlSeconds,
  reportCacheBucketSeconds,
  reportCacheTtlSeconds,
  rollupFreshnessSloHours,
  rollupLookbackHours,
  selectorEdgeCacheTtlSeconds,
  shouldCaptureRawClickContext,
  slowRequestLogMs,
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
    expect(capacityHighWatermarkTtlMs({})).toBe(15_000);
    expect(flowCapExhaustedMemoMs({})).toBe(5_000);
    expect(clickRawContextMode({})).toBe("on");
    expect(slowRequestLogMs({})).toBe(1_000);
    expect(closedClicksCacheTtlSeconds({})).toBe(3_600);
    expect(shouldCaptureRawClickContext({}, "click-1")).toBe(true);
  });

  it("honors valid Worker env overrides including CLICK_RAW_CONTEXT_MODE", () => {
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
      CAPACITY_HIGH_WATERMARK_TTL_SEC: "10",
      FLOW_CAP_EXHAUSTED_MEMO_MS: "0",
      CLICK_RAW_CONTEXT_MODE: "off",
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
    expect(capacityHighWatermarkTtlMs(env)).toBe(10_000);
    expect(flowCapExhaustedMemoMs(env)).toBe(0);
    expect(clickRawContextMode(env)).toBe("off");
    expect(shouldCaptureRawClickContext(env, "click-1")).toBe(false);

    // sample mode deterministically captures ~10% of click IDs
    const sampled = Array.from({ length: 100 }, (_, i) =>
      shouldCaptureRawClickContext({ CLICK_RAW_CONTEXT_MODE: "sample" }, `click-sample-${i}`),
    ).filter(Boolean).length;
    expect(sampled).toBeGreaterThan(0);
    expect(sampled).toBeLessThan(30);
  });
});
describe("D-C first-batch cache TTL env vars", () => {
  it("flowClickCountTtlMs defaults 5000 and clamps", () => {
    expect(flowClickCountTtlMs()).toBe(5_000);
    expect(flowClickCountTtlMs({ FLOW_CLICK_COUNT_TTL_MS: "7000" })).toBe(7_000);
    expect(flowClickCountTtlMs({ FLOW_CLICK_COUNT_TTL_MS: "1" })).toBe(5_000); // 越界回落默认
    expect(flowClickCountTtlMs({ FLOW_CLICK_COUNT_TTL_MS: "999999" })).toBe(5_000);
    expect(flowClickCountTtlMs({ FLOW_CLICK_COUNT_TTL_MS: "nope" })).toBe(5_000);
  });
  it("ipdbGenerationTtlMs defaults 60000 and clamps", () => {
    expect(ipdbGenerationTtlMs()).toBe(60_000);
    expect(ipdbGenerationTtlMs({ IPDB_GENERATION_TTL_MS: "120000" })).toBe(120_000);
    expect(ipdbGenerationTtlMs({ IPDB_GENERATION_TTL_MS: "100" })).toBe(60_000);
    expect(ipdbGenerationTtlMs({ IPDB_GENERATION_TTL_MS: "nope" })).toBe(60_000);
  });
  it("contentKvCacheTtlSeconds defaults 3600 and clamps to KV platform max 86400", () => {
    expect(contentKvCacheTtlSeconds()).toBe(3_600);
    expect(contentKvCacheTtlSeconds({ CLICK_CONFIG_KV_CACHE_TTL_SEC: "2592000" })).toBe(86_400); // #1187：夹到 KV 平台上限
    expect(contentKvCacheTtlSeconds({ CLICK_CONFIG_KV_CACHE_TTL_SEC: "99999999" })).toBe(3_600); // 越界回落默认
  });
  it("selectorEdgeCacheTtlSeconds defaults 0 (disabled) and only accepts >=30", () => {
    expect(selectorEdgeCacheTtlSeconds()).toBe(0);
    expect(selectorEdgeCacheTtlSeconds({ CONFIG_SELECTOR_EDGE_TTL_SEC: "30" })).toBe(30);
    expect(selectorEdgeCacheTtlSeconds({ CONFIG_SELECTOR_EDGE_TTL_SEC: "120" })).toBe(120);
    expect(selectorEdgeCacheTtlSeconds({ CONFIG_SELECTOR_EDGE_TTL_SEC: "10" })).toBe(0); // <30 = disabled
    expect(selectorEdgeCacheTtlSeconds({ CONFIG_SELECTOR_EDGE_TTL_SEC: "999" })).toBe(0); // >300 = disabled
    expect(selectorEdgeCacheTtlSeconds({ CONFIG_SELECTOR_EDGE_TTL_SEC: "bad" })).toBe(0);
  });
  it("ipdbAsnMissingTtlMs defaults 15000 and clamps", () => {
    expect(ipdbAsnMissingTtlMs()).toBe(15_000);
    expect(ipdbAsnMissingTtlMs({ IPDB_ASN_MISSING_TTL_MS: "25000" })).toBe(25_000);
    expect(ipdbAsnMissingTtlMs({ IPDB_ASN_MISSING_TTL_MS: "10" })).toBe(15_000);
    expect(ipdbAsnMissingTtlMs({ IPDB_ASN_MISSING_TTL_MS: "bad" })).toBe(15_000);
  });
  it("outboundAttributionMode defaults to defer and supports sync override", () => {
    expect(outboundAttributionMode()).toBe("defer");
    expect(outboundAttributionMode({})).toBe("defer");
    expect(outboundAttributionMode({ OUTBOUND_ATTRIBUTION_MODE: "sync" })).toBe("sync");
    expect(outboundAttributionMode({ OUTBOUND_ATTRIBUTION_MODE: " SYNC " })).toBe("sync");
    expect(outboundAttributionMode({ OUTBOUND_ATTRIBUTION_MODE: "unknown" })).toBe("defer");
  });
});
