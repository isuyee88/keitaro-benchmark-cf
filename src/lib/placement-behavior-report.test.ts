import { describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { ingestPlacementTelemetryBatch } from "./placement-telemetry";
import {
  loadPlacementBehaviorByDimension,
  loadPlacementBehaviorGrouped,
  mergeBehaviorIntoDimensionRows,
  mergeBehaviorIntoGroupedRows,
} from "./placement-behavior-report";
import type { GroupedRow, ReportRow } from "./report";

function makeGroupedRow(values: string[], clicks = 10): GroupedRow {
  return {
    values,
    clicks,
    uniques: clicks,
    cost: 1,
    bots: 0,
    sales: 0,
    leads: 0,
    rejected: 0,
    cpc: 0.1,
    conversions: 0,
    revenue: 0,
    payout: 0,
    profit: -1,
    cr: 0,
    epc: 0,
    roi: -1,
  };
}

describe("placement-behavior-report", () => {
  it("aggregates dwell, scroll depth, zoom, and LP CTR by campaignId and merges onto report rows", async () => {
    const db = await createTestD1();
    await ingestPlacementTelemetryBatch(db, [
      {
        eventId: "c1:pv",
        clickId: "c1",
        sig: "s",
        campaignId: "105",
        siteId: "ag_1",
        sourceId: "200",
        eventType: "pageview",
        dwellMs: 0,
        interacted: false,
        spend: 0,
        revenue: 0,
      },
      {
        eventId: "c1:eng",
        clickId: "c1",
        sig: "s",
        campaignId: "105",
        siteId: "ag_1",
        sourceId: "200",
        eventType: "engagement",
        dwellMs: 12000,
        interacted: true,
        scrolledOffer1: true,
        lpClicked: true,
        maxScrollPct: 80,
        zoomed: true,
        zoomCount: 2,
        spend: 0,
        revenue: 0,
      },
      {
        eventId: "c2:pv",
        clickId: "c2",
        sig: "s",
        campaignId: "105",
        siteId: "ag_2",
        sourceId: "200",
        eventType: "pageview",
        dwellMs: 0,
        interacted: false,
        spend: 0,
        revenue: 0,
      },
      {
        eventId: "c2:eng",
        clickId: "c2",
        sig: "s",
        campaignId: "105",
        siteId: "ag_2",
        sourceId: "200",
        eventType: "engagement",
        dwellMs: 4000,
        interacted: false,
        scrolledOffer1: false,
        lpClicked: false,
        maxScrollPct: 40,
        zoomed: false,
        zoomCount: 0,
        spend: 0,
        revenue: 0,
      },
    ]);

    const byCampaign = await loadPlacementBehaviorGrouped(db, ["campaignId"]);
    const merged = mergeBehaviorIntoGroupedRows([makeGroupedRow(["105"], 2), makeGroupedRow(["999"], 1)], byCampaign);
    expect(merged[0]).toMatchObject({
      avgDwellMs: 8000,
      avgScrollPct: 0.6,
      scrollOffer1Rate: 0.5,
      interactiveRate: 0.5,
      lpCtr: 0.5,
      zoomRate: 0.5,
      behaviorSamples: 2,
    });
    expect(merged[1].avgDwellMs).toBeUndefined();

    const bySite = await loadPlacementBehaviorGrouped(db, ["campaignId", "subId1"], { campaignId: "105" });
    const mergedSite = mergeBehaviorIntoGroupedRows([makeGroupedRow(["105", "ag_1"], 1)], bySite);
    expect(mergedSite[0]).toMatchObject({
      avgDwellMs: 12000,
      avgScrollPct: 0.8,
      zoomRate: 1,
      lpCtr: 1,
    });
  });

  it("aggregates behavior metrics by landingId via flow_landing_pool and merges into workbench rows", async () => {
    const db = await createTestD1();
    await db.prepare("INSERT INTO landings(id,name,type,state) VALUES(44,'Ticket Hub','local','active')").run();
    await db.prepare("INSERT INTO campaigns(id,name,state) VALUES(110,'rdt-tix-us','active')").run();
    await db
      .prepare(
        "INSERT INTO flows(id,campaign_id,name,state,landing_offer_mode) VALUES(127,110,'Flow 127','active','independent')",
      )
      .run();
    await db.prepare("INSERT INTO flow_landing_pool(flow_id,landing_id,weight,position) VALUES(127,44,100,0)").run();
    await ingestPlacementTelemetryBatch(db, [
      {
        eventId: "t1:pv",
        clickId: "t1",
        sig: "s",
        campaignId: "110",
        siteId: "reddit",
        sourceId: "200",
        eventType: "pageview",
        dwellMs: 0,
        interacted: false,
        spend: 0,
        revenue: 0,
      },
      {
        eventId: "t1:eng",
        clickId: "t1",
        sig: "s",
        campaignId: "110",
        siteId: "reddit",
        sourceId: "200",
        eventType: "engagement",
        dwellMs: 19600,
        interacted: true,
        scrolledOffer1: true,
        lpClicked: true,
        maxScrollPct: 100,
        zoomed: false,
        zoomCount: 0,
        spend: 0,
        revenue: 0,
      },
    ]);

    const byLanding = await loadPlacementBehaviorByDimension(db, "landingId");
    expect(byLanding.get("44")).toMatchObject({
      avgDwellMs: 19600,
      avgScrollPct: 1,
      scrollOffer1Rate: 1,
      interactiveRate: 1,
      lpClicks: 1,
      lpCtr: 1,
    });

    const groupedLanding = await loadPlacementBehaviorGrouped(db, ["landingId"]);
    expect(groupedLanding.get(JSON.stringify(["44"]))).toMatchObject({ avgDwellMs: 19600, lpClicks: 1 });

    const wbRow: ReportRow = {
      campaignId: "",
      offerId: "",
      flowId: null,
      landingId: "44",
      sourceId: null,
      subId: null,
      country: null,
      device: null,
      os: null,
      browser: null,
      clicks: 1,
      uniques: 1,
    };
    const mergedWb = mergeBehaviorIntoDimensionRows([wbRow], byLanding, "landingId");
    expect(mergedWb[0]).toMatchObject({ avgDwellMs: 19600, avgScrollPct: 1, lpClicks: 1, lpCtr: 1 });
  });

  it("skips unsupported grouping dimensions cleanly", async () => {
    const db = await createTestD1();
    const res = await loadPlacementBehaviorGrouped(db, ["country"]);
    expect(res.size).toBe(0);
  });
});
