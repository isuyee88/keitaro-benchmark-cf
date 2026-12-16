import { describe, expect, it } from "vitest";
import {
  LpRumPayloadV1Schema,
  RUM_METRIC_KEYS,
  RUM_SOURCE_KINDS,
  type LpRumPayloadV1,
  type RumSourceKind,
  type RumVitalsMetrics,
} from "./rum-contract";

describe("shared/rum-contract", () => {
  it("exports RUM_METRIC_KEYS, RUM_SOURCE_KINDS, and RumVitalsMetrics contract", () => {
    expect(RUM_METRIC_KEYS).toEqual(["ttfbP75", "lcpP75", "clsP75", "inpP75", "fcpP75", "rumSamples"]);
    expect(RUM_SOURCE_KINDS).toEqual(["cf_rum", "lp_beacon", "auto"]);

    const sourceKind: RumSourceKind = "cf_rum";
    const metrics: RumVitalsMetrics = {
      ttfbP50: 110,
      ttfbP75: 180,
      lcpP75: 1200,
      clsP75: 0.045,
      inpP75: 60,
      fcpP75: 750,
      rumSamples: 42,
    };
    expect(sourceKind).toBe("cf_rum");
    expect(metrics.rumSamples).toBe(42);
  });

  it("accepts a valid landing-site payload", () => {
    const payload: LpRumPayloadV1 = {
      v: 1,
      sourceKind: "lp_beacon",
      host: "lp.example.com",
      path: "/offer-a",
      clickId: "clk_12345.abc",
      campaignId: "101",
      landingId: "202",
      dwellMs: 4200,
      maxScrollPct: 80,
      isHardBounce: false,
      isEngaged: true,
      ctaClicked: true,
      touchCount: 2,
      scrollCount: 5,
      clickCount: 1,
      ttfbMs: 120,
      lcpMs: 1100,
      cls: 0.02,
      inpMs: 45,
      fcpMs: 600,
    };

    const parsed = LpRumPayloadV1Schema.safeParse(payload);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual(payload);
    }
  });

  it("accepts a valid EMDASH cross-origin payload with siteKey", () => {
    const parsed = LpRumPayloadV1Schema.safeParse({
      v: 1,
      sourceKind: "lp_beacon",
      host: "emdash.partner.example",
      path: "/promo/spring",
      siteKey: "emdash_site_live_01",
      subId1: "pub_99",
      subId2: "adset_1",
      subId3: "creative_7",
      dwellMs: 1500,
      maxScrollPct: 5,
      isHardBounce: true,
      isEngaged: false,
      ctaClicked: false,
      touchCount: 0,
      scrollCount: 0,
      clickCount: 0,
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.siteKey).toBe("emdash_site_live_01");
      expect(parsed.data.subId1).toBe("pub_99");
    }
  });

  it("rejects invalid version (v: 2) and out-of-range maxScrollPct (150)", () => {
    const badVersion = LpRumPayloadV1Schema.safeParse({
      v: 2,
      sourceKind: "lp_beacon",
      host: "lp.example.com",
      path: "/offer-a",
      dwellMs: 1000,
      maxScrollPct: 50,
      isHardBounce: false,
      isEngaged: true,
      ctaClicked: false,
      touchCount: 0,
      scrollCount: 1,
      clickCount: 0,
    });
    expect(badVersion.success).toBe(false);

    const badScroll = LpRumPayloadV1Schema.safeParse({
      v: 1,
      sourceKind: "lp_beacon",
      host: "lp.example.com",
      path: "/offer-a",
      dwellMs: 1000,
      maxScrollPct: 150,
      isHardBounce: false,
      isEngaged: true,
      ctaClicked: false,
      touchCount: 0,
      scrollCount: 1,
      clickCount: 0,
    });
    expect(badScroll.success).toBe(false);
  });
});
