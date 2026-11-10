import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { independentFixture, runtimeOrigin, runtimeSecret } from "../lib/testing/independent-runtime-fixture";
import { createCt3 } from "../lib/ct3";
import { syncCampaignFlows } from "../lib/flow-config";
import { syncCampaignConfig } from "../lib/campaign-config";
import { adminRequest } from "../lib/testing/admin-request";

describe("Campaign link to independent runtime and primary capacity", () => {
  let fixture: Awaited<ReturnType<typeof independentFixture>>;
  let values: Map<string, string>;
  const ct3 = createCt3();
  beforeEach(async () => {
    fixture = await independentFixture("after_click", true);
    fixture.DB.raw.exec(`INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES(2,4);
      UPDATE flows SET offer_selection='after_click' WHERE id=2;
      UPDATE campaigns SET cost=1.25 WHERE id=1;`);
    values = new Map();
    fixture.env.DOMAIN_CONFIG_CACHE = {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => {
        values.set(key, value);
      },
      delete: async (key: string) => {
        values.delete(key);
      },
    } as unknown as KVNamespace;
    fixture.env.UNIQUE_DO = {
      idFromName: () => "campaign",
      get: () => ({ isUnique: vi.fn().mockResolvedValue({ isUnique: true }) }),
    } as unknown as DurableObjectNamespace;
    const campaign = await fixture.DB.prepare("SELECT * FROM campaigns WHERE id=1").first();
    await syncCampaignConfig(fixture.env.DOMAIN_CONFIG_CACHE, { ...campaign, id: "1" });
    await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, "1");
  });
  afterEach(() => fixture.DB.close());
  const click = async (token?: string) =>
    app.request(
      `${runtimeOrigin}/c/${token ?? (await ct3.sign(fixture.root, runtimeSecret))}`,
      { headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "1.2.3.4" } },
      { ...fixture.env },
    );

  it("signs a Campaign without a default Offer when its active independent pool is runnable", async () => {
    const response = await adminRequest(
      "/api/admin/tracking-links",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ campaignId: "1", flowId: "2" }),
      },
      { ...fixture.env },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { token: string };
    expect((await click(body.token)).status).toBe(302);
  });

  it("delivers an Offer-only independent Flow with one root click and cost", async () => {
    const response = await click();
    expect(response.status).toBe(302);
    const target = new URL(response.headers.get("location")!);
    expect(target.hostname).toBe("offer.example");
    const actual = await ct3.verify(target.searchParams.get("subid")!, runtimeSecret, "");
    expect(actual).toMatchObject({
      campaignId: "1",
      flowId: "2",
      offerId: "4",
      landingId: "",
      attributionLocked: true,
    });
    expect(actual?.clickId).not.toBe(fixture.root.clickId);
    expect(fixture.writeClick).toHaveBeenCalledTimes(1);
    expect(fixture.writeClick.mock.calls[0][0].doubles).toEqual([1, 1.25, 0, 1]);
    expect(fixture.writeProgression).not.toHaveBeenCalled(); // Authority is installed separately.
  });

  it.each(["paired", "independent"])(
    "%s delivery uses primary capacity fallback and signs the actual Offer",
    async (mode) => {
      fixture.DB.raw.exec("UPDATE offers SET conversion_cap_enabled=1,daily_cap=0,alternative_offer_id='5' WHERE id=4");
      if (mode === "paired") {
        fixture.DB.raw.exec(
          "DELETE FROM flow_offer_pool; UPDATE flows SET landing_offer_mode='paired',offer_id='4' WHERE id=2",
        );
        values.set("offer:4", JSON.stringify({ offerId: "4", url: "https://stale.example/", status: "active" }));
      }
      await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, "1");
      const response = await click();
      expect(response.status).toBe(302);
      const target = new URL(response.headers.get("location")!);
      expect(target.hostname).toBe("alternative.example");
      expect(await ct3.verify(target.searchParams.get("subid")!, runtimeSecret, "")).toMatchObject({
        offerId: "5",
        attributionLocked: true,
      });
      expect(fixture.writeClick).toHaveBeenCalledTimes(1);
      expect(fixture.writeClick.mock.calls[0][0].blobs[1]).toBe("5");
    },
  );

  it("rejects an unpublished independent pointer without falling back to the token Offer", async () => {
    const flows = JSON.parse(values.get("flows:1")!);
    delete flows[0].flowVersionId;
    values.set("flows:1", JSON.stringify(flows));
    expect((await click()).status).toBe(404);
    expect(fixture.writeClick).not.toHaveBeenCalled();
  });

  it("preserves a small positive CPC when the JavaScript number uses exponent notation", async () => {
    await fixture.DB.prepare("UPDATE campaigns SET cost=? WHERE id=1").bind(0.00000001).run();
    const campaign = await fixture.DB.prepare("SELECT * FROM campaigns WHERE id=1").first();
    await syncCampaignConfig(fixture.env.DOMAIN_CONFIG_CACHE, { ...campaign, id: "1" });
    const response = await click();
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).searchParams.get("cost")).toBe("0.00000001");
    expect(fixture.writeClick.mock.calls[0][0].doubles[1]).toBe(0.00000001);
  });

  it("uses the D1 creation boundary for a new Flow's all-time limit", async () => {
    fixture.env.ANALYTICS_SQL = { query: vi.fn().mockResolvedValue({ data: [] }) } as unknown as AnalyticsSQLBinding;
    await fixture.DB.prepare("UPDATE flows SET filters=?,created_at=? WHERE id=2")
      .bind(
        JSON.stringify({
          version: 2,
          mode: "AND",
          rows: [{ type: "limit_clicks", mode: "IS", match: "exact", values: ["10"], window: "all_time" }],
        }),
        new Date().toISOString(),
      )
      .run();
    await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, "1");
    const token = await ct3.sign({ ...fixture.root, flowId: "" }, runtimeSecret);
    expect((await click(token)).status).toBe(302);
  });
});
