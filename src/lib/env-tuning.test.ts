import { describe, expect, it } from "vitest";
import {
  backfillConversionIntervalMinutes,
  botIpdbSyncBudgetMs,
  capacityHighWatermarkTtlMs,
  clickIpdbReadMode,
  clickRawContextMode,
  closedClicksCacheTtlSeconds,
  configPrewarmActiveWindowHours,
  configSelectorMemoMs,
  configSelectorSwrSeconds,
  contentKvCacheTtlSeconds,
  cronTaskTimeoutMs,
  flowCapExhaustedMemoMs,
  flowClickCountTtlMs,
  globalUniqueDoEnabled,
  ipdbAsnMissingTtlSeconds,
  ipdbBucketCacheTtlSeconds,
  ipdbGenerationTtlSeconds,
  notificationsCacheTtlSeconds,
  outboundAttributionMode,
  rangeHistoricalCacheTtlSeconds,
  rangeLiveCacheTtlSeconds,
  reportCacheBucketSeconds,
  reportCacheTtlSeconds,
  retentionDaysFromEnv,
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
  it("ipdbGenerationTtlSeconds defaults 86400 (24h), clamps 5..604800, and falls back to legacy MS", () => {
    expect(ipdbGenerationTtlSeconds()).toBe(86_400);
    expect(ipdbGenerationTtlSeconds({ IPDB_GENERATION_TTL_SEC: "120" })).toBe(120);
    expect(ipdbGenerationTtlSeconds({ IPDB_GENERATION_TTL_SEC: "604800" })).toBe(604_800);
    expect(ipdbGenerationTtlSeconds({ IPDB_GENERATION_TTL_SEC: "2" })).toBe(86_400);
    expect(ipdbGenerationTtlSeconds({ IPDB_GENERATION_TTL_SEC: "nope" })).toBe(86_400);
    // 兼容旧 IPDB_GENERATION_TTL_MS/1000
    expect(ipdbGenerationTtlSeconds({ IPDB_GENERATION_TTL_MS: "120000" })).toBe(120);
    expect(ipdbGenerationTtlSeconds({ IPDB_GENERATION_TTL_SEC: "300", IPDB_GENERATION_TTL_MS: "120000" })).toBe(300);
    expect(ipdbGenerationTtlSeconds({ IPDB_GENERATION_TTL_MS: "100" })).toBe(86_400);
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
  it("ipdbAsnMissingTtlSeconds defaults 15, clamps 1..86400, and falls back to legacy MS", () => {
    expect(ipdbAsnMissingTtlSeconds()).toBe(15);
    expect(ipdbAsnMissingTtlSeconds({ IPDB_ASN_MISSING_TTL_SEC: "25" })).toBe(25);
    expect(ipdbAsnMissingTtlSeconds({ IPDB_ASN_MISSING_TTL_SEC: "0" })).toBe(15);
    expect(ipdbAsnMissingTtlSeconds({ IPDB_ASN_MISSING_TTL_SEC: "bad" })).toBe(15);
    // 兼容旧 IPDB_ASN_MISSING_TTL_MS/1000
    expect(ipdbAsnMissingTtlSeconds({ IPDB_ASN_MISSING_TTL_MS: "25000" })).toBe(25);
    expect(ipdbAsnMissingTtlSeconds({ IPDB_ASN_MISSING_TTL_SEC: "30", IPDB_ASN_MISSING_TTL_MS: "25000" })).toBe(30);
    expect(ipdbAsnMissingTtlSeconds({ IPDB_ASN_MISSING_TTL_MS: "10" })).toBe(15);
  });
  it("ipdbBucketCacheTtlSeconds defaults 86400 (24h) and clamps 60..604800", () => {
    expect(ipdbBucketCacheTtlSeconds()).toBe(86_400);
    expect(ipdbBucketCacheTtlSeconds({ IPDB_BUCKET_CACHE_TTL_SEC: "3600" })).toBe(3_600);
    expect(ipdbBucketCacheTtlSeconds({ IPDB_BUCKET_CACHE_TTL_SEC: "604800" })).toBe(604_800);
    expect(ipdbBucketCacheTtlSeconds({ IPDB_BUCKET_CACHE_TTL_SEC: "30" })).toBe(86_400);
    expect(ipdbBucketCacheTtlSeconds({ IPDB_BUCKET_CACHE_TTL_SEC: "bad" })).toBe(86_400);
  });
  it("botIpdbSyncBudgetMs defaults 0 (strict), accepts 1..1000, clamps finite env values, ignores junk", () => {
    expect(botIpdbSyncBudgetMs()).toBe(0);
    expect(botIpdbSyncBudgetMs({})).toBe(0);
    expect(botIpdbSyncBudgetMs({ BOT_IPDB_SYNC_BUDGET_MS: "0" })).toBe(0);
    expect(botIpdbSyncBudgetMs({ BOT_IPDB_SYNC_BUDGET_MS: "80" })).toBe(80);
    expect(botIpdbSyncBudgetMs({ BOT_IPDB_SYNC_BUDGET_MS: "1000" })).toBe(1_000);
    expect(botIpdbSyncBudgetMs({ BOT_IPDB_SYNC_BUDGET_MS: "2000" })).toBe(1_000); // clamp 上界
    expect(botIpdbSyncBudgetMs({ BOT_IPDB_SYNC_BUDGET_MS: "-5" })).toBe(0); // clamp 下界
    expect(botIpdbSyncBudgetMs({ BOT_IPDB_SYNC_BUDGET_MS: "80.4" })).toBe(80); // 取整
    expect(botIpdbSyncBudgetMs({ BOT_IPDB_SYNC_BUDGET_MS: "bad" })).toBe(0);
    expect(botIpdbSyncBudgetMs({ BOT_IPDB_SYNC_BUDGET_MS: "" })).toBe(0);
  });
  it("clickIpdbReadMode defaults to flat and accepts flat|d1|kv (unknown values fall back to flat)", () => {
    expect(clickIpdbReadMode()).toBe("flat");
    expect(clickIpdbReadMode({})).toBe("flat");
    expect(clickIpdbReadMode({ CLICK_IPDB_READ_MODE: "flat" })).toBe("flat");
    expect(clickIpdbReadMode({ CLICK_IPDB_READ_MODE: "d1" })).toBe("d1");
    expect(clickIpdbReadMode({ CLICK_IPDB_READ_MODE: " KV " })).toBe("kv");
    expect(clickIpdbReadMode({ CLICK_IPDB_READ_MODE: "D1" })).toBe("d1");
    expect(clickIpdbReadMode({ CLICK_IPDB_READ_MODE: "unknown" })).toBe("flat");
    expect(clickIpdbReadMode({ CLICK_IPDB_READ_MODE: "" })).toBe("flat");
  });
  it("configSelectorSwrSeconds defaults 30, allows 0..300 (0 disables SWR)", () => {
    expect(configSelectorSwrSeconds()).toBe(30);
    expect(configSelectorSwrSeconds({})).toBe(30);
    expect(configSelectorSwrSeconds({ CONFIG_SELECTOR_SWR_SEC: "0" })).toBe(0);
    expect(configSelectorSwrSeconds({ CONFIG_SELECTOR_SWR_SEC: "45" })).toBe(45);
    expect(configSelectorSwrSeconds({ CONFIG_SELECTOR_SWR_SEC: "300" })).toBe(300);
    expect(configSelectorSwrSeconds({ CONFIG_SELECTOR_SWR_SEC: "-1" })).toBe(30);
    expect(configSelectorSwrSeconds({ CONFIG_SELECTOR_SWR_SEC: "301" })).toBe(30);
    expect(configSelectorSwrSeconds({ CONFIG_SELECTOR_SWR_SEC: "bad" })).toBe(30);
  });
  it("outboundAttributionMode defaults to defer and supports sync override", () => {
    expect(outboundAttributionMode()).toBe("defer");
    expect(outboundAttributionMode({})).toBe("defer");
    expect(outboundAttributionMode({ OUTBOUND_ATTRIBUTION_MODE: "sync" })).toBe("sync");
    expect(outboundAttributionMode({ OUTBOUND_ATTRIBUTION_MODE: " SYNC " })).toBe("sync");
    expect(outboundAttributionMode({ OUTBOUND_ATTRIBUTION_MODE: "unknown" })).toBe("defer");
  });
  it("backfillConversionIntervalMinutes defaults 5 and clamps 0..60 (0 disables)", () => {
    expect(backfillConversionIntervalMinutes()).toBe(5);
    expect(backfillConversionIntervalMinutes({})).toBe(5);
    expect(backfillConversionIntervalMinutes({ BACKFILL_CONVERSION_INTERVAL_MIN: "0" })).toBe(0);
    expect(backfillConversionIntervalMinutes({ BACKFILL_CONVERSION_INTERVAL_MIN: "1" })).toBe(1);
    expect(backfillConversionIntervalMinutes({ BACKFILL_CONVERSION_INTERVAL_MIN: "60" })).toBe(60);
    expect(backfillConversionIntervalMinutes({ BACKFILL_CONVERSION_INTERVAL_MIN: "-1" })).toBe(5);
    expect(backfillConversionIntervalMinutes({ BACKFILL_CONVERSION_INTERVAL_MIN: "61" })).toBe(5);
    expect(backfillConversionIntervalMinutes({ BACKFILL_CONVERSION_INTERVAL_MIN: "bad" })).toBe(5);
  });
  it("configPrewarmActiveWindowHours defaults 24 and clamps 0..720 (0 = all active)", () => {
    expect(configPrewarmActiveWindowHours()).toBe(24);
    expect(configPrewarmActiveWindowHours({})).toBe(24);
    expect(configPrewarmActiveWindowHours({ CONFIG_PREWARM_ACTIVE_WINDOW_HOURS: "0" })).toBe(0);
    expect(configPrewarmActiveWindowHours({ CONFIG_PREWARM_ACTIVE_WINDOW_HOURS: "48" })).toBe(48);
    expect(configPrewarmActiveWindowHours({ CONFIG_PREWARM_ACTIVE_WINDOW_HOURS: "720" })).toBe(720);
    expect(configPrewarmActiveWindowHours({ CONFIG_PREWARM_ACTIVE_WINDOW_HOURS: "-1" })).toBe(24);
    expect(configPrewarmActiveWindowHours({ CONFIG_PREWARM_ACTIVE_WINDOW_HOURS: "721" })).toBe(24);
    expect(configPrewarmActiveWindowHours({ CONFIG_PREWARM_ACTIVE_WINDOW_HOURS: "bad" })).toBe(24);
  });
  it("retentionDaysFromEnv defaults 30/90/180/365 and clamps 1..3650", () => {
    expect(retentionDaysFromEnv()).toEqual({
      admin_logs: 30,
      conversion_click_context: 90,
      conversion_status_history: 180,
      click_stats_hourly: 365,
    });
    expect(
      retentionDaysFromEnv({
        RETENTION_ADMIN_LOGS_DAYS: "14",
        RETENTION_CONTEXT_DAYS: "60",
        RETENTION_STATUS_HISTORY_DAYS: "240",
        RETENTION_ROLLUP_DAYS: "730",
      }),
    ).toEqual({
      admin_logs: 14,
      conversion_click_context: 60,
      conversion_status_history: 240,
      click_stats_hourly: 730,
    });
    expect(
      retentionDaysFromEnv({
        RETENTION_ADMIN_LOGS_DAYS: "0",
        RETENTION_CONTEXT_DAYS: "9999",
        RETENTION_STATUS_HISTORY_DAYS: "bad",
      }),
    ).toEqual({
      admin_logs: 30,
      conversion_click_context: 90,
      conversion_status_history: 180,
      click_stats_hourly: 365,
    });
  });
  it("globalUniqueDoEnabled defaults true and disables on off/false/0", () => {
    expect(globalUniqueDoEnabled()).toBe(true);
    expect(globalUniqueDoEnabled({})).toBe(true);
    expect(globalUniqueDoEnabled({ GLOBAL_UNIQUE_DO_MODE: "on" })).toBe(true);
    expect(globalUniqueDoEnabled({ GLOBAL_UNIQUE_DO_MODE: "off" })).toBe(false);
    expect(globalUniqueDoEnabled({ GLOBAL_UNIQUE_DO_MODE: " FALSE " })).toBe(false);
    expect(globalUniqueDoEnabled({ GLOBAL_UNIQUE_DO_MODE: "0" })).toBe(false);
  });
});
