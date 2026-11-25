import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { independentFixture, runtimeOrigin, runtimeSecret } from "../lib/testing/independent-runtime-fixture";
import { createCt3 } from "../lib/ct3";
import { syncCampaignConfig } from "../lib/campaign-config";
import { syncCampaignFlows } from "../lib/flow-config";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";

describe("internal Send to Campaign delivery", () => {
  let fixture: Awaited<ReturnType<typeof independentFixture>>;
  let values: Map<string, string>;
  const unique = vi.fn();
  const putContext = vi.fn();
  const putAttribution = vi.fn();
  const ct3 = createCt3();
  beforeEach(async () => {
    fixture = await independentFixture("before_click", true);
    fixture.DB.raw.exec(`
      UPDATE campaigns SET cost=1.25 WHERE id=1;
      UPDATE flows SET landing_offer_mode='paired',action_type='send_to_campaign',action_payload='6' WHERE id=2;
      INSERT INTO campaigns(id,name,cost,default_offer_id,default_source_id) VALUES(6,'Child',99,'4','88');
      INSERT INTO flows(id,campaign_id,name,offer_id) VALUES(7,'6','Child flow','4');
      INSERT INTO app_settings(key,value) VALUES('privacy','{"allowCollectingData":true}');
    `);
    await fixture.DB.prepare("UPDATE campaigns SET parameters=? WHERE id=6")
      .bind(JSON.stringify([{ name: "cost", value: "{cost}" }]))
      .run();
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
    unique.mockReset().mockResolvedValue({ isUnique: true });
    putContext.mockReset().mockResolvedValue({ status: "captured" });
    putAttribution.mockReset().mockResolvedValue({ status: "captured" });
    fixture.env.CLICK_CONTEXT_DO = {
      idFromName: (name: string) => name,
      get: () => ({ putContext, putAttribution }),
    } as unknown as DurableObjectNamespace;
    fixture.env.UNIQUE_DO = {
      idFromName: (name: string) => name,
      get: () => ({ isUnique: unique }),
    } as unknown as DurableObjectNamespace;
    await publish();
  });
  afterEach(() => fixture.DB.close());
  async function publish() {
    for (const id of ["1", "6"]) {
      const row = await fixture.DB.prepare("SELECT * FROM campaigns WHERE id=?").bind(id).first();
      await syncCampaignConfig(fixture.env.DOMAIN_CONFIG_CACHE, { ...row, id });
      await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, id);
    }
  }
  const click = async () =>
    app.request(
      `${runtimeOrigin}/c/${await ct3.sign({ ...fixture.root, sourceId: "9" }, runtimeSecret)}`,
      { headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "1.2.3.4" } },
      fixture.env,
    );

  it("shares root attribution, charges entry cost once and records parent and child observations", async () => {
    const response = await click();
    expect(response.status).toBe(302);
    const target = new URL(response.headers.get("location")!);
    expect(putAttribution).toHaveBeenCalledOnce();
    const attribution = putAttribution.mock.calls[0][0];
    expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(attribution.clickId);
    expect(attribution).toMatchObject({ campaignId: "6", flowId: "7", offerId: "4", sourceId: "9" });
    expect(target.searchParams.get("cost")).toBe("1.25");
    expect(unique).toHaveBeenCalledTimes(1);
    const points = fixture.writeClick.mock.calls.map(([point]) => point);
    expect(points).toHaveLength(2);
    expect(points.map((point) => point.indexes[0])).toEqual(["1", "6"]);
    expect(points.map((point) => point.doubles[1])).toEqual([1.25, 0]);
    expect(points[0].blobs[0]).toBe(points[1].blobs[0]);
    expect(points.map((point) => point.blobs[4])).toEqual(["9", "9"]);
    expect(putContext).toHaveBeenCalledOnce();
    expect(putContext.mock.calls[0][0]).toMatchObject({ clickId: attribution.clickId, campaignIds: ["1", "6"] });
  });

  it("can stop parent collection without changing target navigation or duplicating cost", async () => {
    fixture.DB.raw.exec("UPDATE flows SET collect_clicks=0 WHERE id=2");
    await publish();
    expect((await click()).status).toBe(302);
    expect(fixture.writeClick).toHaveBeenCalledTimes(1);
    expect(fixture.writeClick.mock.calls[0][0].indexes).toEqual(["6"]);
    expect(fixture.writeClick.mock.calls[0][0].doubles[1]).toBe(0);
    expect(unique).toHaveBeenCalledTimes(1);
    expect(putContext).toHaveBeenCalledOnce();
    expect(putContext.mock.calls[0][0].campaignIds).toEqual(["6"]);
  });

  it("rejects a paused primary target even when its KV snapshot is active", async () => {
    fixture.DB.raw.exec("UPDATE campaigns SET state='inactive' WHERE id=6");
    expect((await click()).status).toBe(404);
    expect(fixture.writeClick).not.toHaveBeenCalled();
  });

  it("rejects a circular chain without outbound HTTP requests or click observations", async () => {
    fixture.DB.raw.exec("UPDATE flows SET offer_id=NULL,action_type='send_to_campaign',action_payload='1' WHERE id=7");
    await publish();
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      expect((await click()).status).toBe(404);
      expect(fetch).not.toHaveBeenCalled();
      expect(fixture.writeClick).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
});
