import { describe, expect, it } from "vitest";
import type { PostbackIngestMessageV1 } from "../../lib/postback-ingest-message";
import { buildEnrichedPostbackRecord } from "./queue-persist";

const baseMsg: PostbackIngestMessageV1 = {
  version: 1,
  messageId: "msg-1",
  receivedAt: "2026-12-21T02:00:00.000Z",
  clickId: "clk-42",
  conversionId: "conv-42",
  status: "Approved",
  payout: 10,
  currency: "eur",
};

describe("postback queue-persist enrichment (#1780 Slice 2.3e)", () => {
  it("prefers explicit message fields over AE fallback and populates click metadata", () => {
    const rec = buildEnrichedPostbackRecord(
      { ...baseMsg, campaignId: "camp-msg" },
      {
        click_id: "clk-42",
        campaign_id: "camp-ae",
        offer_id: "off-ae",
        flow_id: "fl-ae",
        landing_id: "lp-ae",
        source_id: "src-ae",
        country: "US",
        device: "mobile",
        ua: "Mozilla/5.0",
        fbc: "fb.1.123",
        fbp: "fb.1.456",
        ttclid: "tt-789",
        event_source_url: "/lp/offer-42",
      },
    );

    expect(rec.aeMatched).toBe(true);
    expect(rec.isRefund).toBe(false);
    expect(rec.status).toBe("approved");
    expect(rec.currency).toBe("EUR");
    expect(rec.revenue).toBe(10);
    expect(rec.campaignId).toBe("camp-msg");
    expect(rec.offerId).toBe("off-ae");
    expect(rec.fbc).toBe("fb.1.123");
    expect(rec.eventSourceUrl).toBe("/lp/offer-42");
  });

  it("preserves negative refund payouts and handles missing AE rows safely", () => {
    const rec = buildEnrichedPostbackRecord({ ...baseMsg, payout: -25.5, revenue: -30, status: "refund" }, null);

    expect(rec.aeMatched).toBe(false);
    expect(rec.isRefund).toBe(true);
    expect(rec.payout).toBe(-25.5);
    expect(rec.revenue).toBe(-30);
    expect(rec.campaignId).toBeNull();
    expect(rec.ua).toBeNull();
  });
});
