import { describe, expect, it } from "vitest";
import { CLICK_ATTRIBUTION_TTL_MS, buildClickAttribution, validateClickAttribution } from "./click-attribution";

const clickId = "019a3f2c-7d1e-7abc-8def-0123456789ab";

describe("click attribution record", () => {
  it("builds a seven-day record with normalized empty slots", () => {
    const record = buildClickAttribution({
      clickId,
      campaignId: "12",
      offerId: "34",
      capturedAt: "2026-11-25T00:00:00.000Z",
    });
    expect(record).toMatchObject({
      v: 1,
      campaignId: "12",
      offerId: "34",
      flowId: "",
      landingId: "",
      sourceId: "",
    });
    expect(record.expiresAt - Date.parse(record.capturedAt)).toBe(CLICK_ATTRIBUTION_TTL_MS);
  });

  it("rejects oversized or control-character decoration fields", () => {
    expect(() =>
      buildClickAttribution({
        clickId: "x",
        campaignId: "1",
        sourceId: "bad\u0000value",
      }),
    ).toThrow();
  });

  it("rejects a control character in sourceId even with a valid UUID clickId", () => {
    expect(() =>
      buildClickAttribution({
        clickId,
        campaignId: "1",
        sourceId: "bad\u0000value",
      }),
    ).toThrow();
  });

  it("validates existing records without recomputing the time window", () => {
    const record = buildClickAttribution({ clickId, campaignId: "12", capturedAt: "2026-11-25T00:00:00.000Z" });
    expect(validateClickAttribution(record)).toEqual(record);
    expect(validateClickAttribution({ ...record, expiresAt: record.expiresAt + 1 })).toBeNull();
    expect(validateClickAttribution({ ...record, clickId: "not-a-uuid" })).toBeNull();
    expect(validateClickAttribution({ ...record, campaignId: "x".repeat(129) })).toBeNull();
  });
});
