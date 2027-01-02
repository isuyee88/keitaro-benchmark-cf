import { describe, expect, it } from "vitest";
import {
  buildProgressionOfferClicksQuery,
  decodeProgressionOfferClicks,
  mergeProgressionOfferClicks,
  readProgressionOfferClicks,
} from "./progression-offer-clicks";
import type { ReportRow } from "./report";

function makeOfferRow(offerId: string, clicks: number, cost = 0): ReportRow {
  return {
    campaignId: "",
    offerId,
    flowId: null,
    landingId: null,
    sourceId: null,
    subId: null,
    country: null,
    device: null,
    os: null,
    browser: null,
    clicks,
    uniques: clicks,
    cost,
  };
}

describe("progression-offer-clicks", () => {
  it("builds SQL scoped strictly to after_click landing offer_visit events", () => {
    const q = buildProgressionOfferClicksQuery("production", "2026-12-28T00:00:00.000Z", {
      untilISO: "2027-01-02T23:59:59.000Z",
      campaignId: "105",
    });
    expect(q.query).toContain('events.analyticsEngine."keitaro_progression_events"');
    expect(q.query).toContain("blob2 = $offerVisit");
    expect(q.query).toContain("double2 = 1");
    expect(q.query).toContain("blob11 = $afterStage");
    expect(q.query).toContain("blob7 != ''");
    expect(q.query).toContain("GROUP BY blob7");
    expect(q.params).toMatchObject({
      offerVisit: "offer_visit",
      afterStage: "after",
      campaignId: "105",
    });
  });

  it("decodes valid offer rows and ignores empty/invalid/click-AE entries", () => {
    const map = decodeProgressionOfferClicks({
      data: [
        { progOfferId: "167", offerCtaClicks: 12 },
        { progOfferId: "169", offerCtaClicks: "5" },
        { progOfferId: "", offerCtaClicks: 3 },
        { progOfferId: "164", offerCtaClicks: 0 },
        { offerId: "offer-1", clicks: "100" },
      ],
    });
    expect([...map.entries()]).toEqual([
      ["167", 12],
      ["169", 5],
    ]);
  });

  it("merges after_click CTA clicks into existing offers and adds missing landing-only offers", () => {
    const merged = mergeProgressionOfferClicks(
      [makeOfferRow("143", 50, 12.5), makeOfferRow("167", 2, 0.2)],
      new Map([
        ["167", 10],
        ["169", 7],
      ]),
    );
    const byId = new Map(merged.map((r) => [r.offerId, r]));
    expect(byId.get("143")?.clicks).toBe(50);
    expect(byId.get("167")).toMatchObject({ clicks: 12, uniques: 12, cost: 0.2 });
    expect(byId.get("169")).toMatchObject({ clicks: 7, uniques: 7, cost: 0 });
  });

  it("returns empty map gracefully when ANALYTICS_SQL binding is missing or fails", async () => {
    expect((await readProgressionOfferClicks(undefined, "production", "2026-12-28T00:00:00.000Z")).size).toBe(0);
    const failingSql = {
      query: async () => {
        throw new Error("AE down");
      },
    } as unknown as AnalyticsSQLBinding;
    expect((await readProgressionOfferClicks(failingSql, "production", "2026-12-28T00:00:00.000Z")).size).toBe(0);
  });
});
