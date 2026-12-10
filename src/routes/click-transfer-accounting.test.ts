import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { syncCampaignConfig } from "../lib/campaign-config";
import { syncCampaignFlows } from "../lib/flow-config";
import { independentFixture, runtimeOrigin, runtimeSecret } from "../lib/testing/independent-runtime-fixture";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";

describe("Campaign transfer observations and single-entry cost", () => {
  let fixture: Awaited<ReturnType<typeof independentFixture>>;
  let values: Map<string, string>;
  const unique = vi.fn();
  const putAttribution = vi.fn();
  const idFromName = vi.fn((name: string) => name);
  const getShard = vi.fn(() => ({ isUnique: unique }));
  const ct3 = createCt3();
  const parameters = JSON.stringify([
    { name: "cost", value: "{cost}" },
    { name: "source", value: "{source}" },
    { name: "keyword", value: "{keyword}" },
    { name: "sub_id_1", value: "{sub_id_1}" },
  ]);

  beforeEach(async () => {
    fixture = await independentFixture("before_click", true);
    fixture.DB.raw.exec(`
      UPDATE campaigns SET cost=1.25 WHERE id=1;
      UPDATE flows SET landing_offer_mode='paired',action_type='send_to_campaign',action_payload='6' WHERE id=2;
      INSERT INTO campaigns(id,name,cost,default_offer_id,default_source_id) VALUES(6,'Child',99,'4','88');
      INSERT INTO flows(id,campaign_id,name,offer_id) VALUES(7,'6','Child flow','4');
    `);
    await fixture.DB.prepare("UPDATE campaigns SET parameters=? WHERE id=6").bind(parameters).run();
    values = new Map();
    fixture.env.DOMAIN_CONFIG_CACHE = {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => {
        values.set(key, value);
      },
    } as unknown as KVNamespace;
    unique.mockReset().mockResolvedValue({ isUnique: true });
    putAttribution.mockReset().mockResolvedValue({ status: "captured" });
    idFromName.mockClear();
    getShard.mockClear();
    fixture.env.UNIQUE_DO = { idFromName, get: getShard } as unknown as DurableObjectNamespace;
    fixture.env.CLICK_CONTEXT_DO = {
      idFromName: () => "attribution",
      get: () => ({ putAttribution }),
    } as unknown as DurableObjectNamespace;
    await publish();
  });
  afterEach(() => fixture.DB.close());

  async function publish(ids = ["1", "6"]) {
    for (const id of ids) {
      const row = await fixture.DB.prepare("SELECT * FROM campaigns WHERE id=?").bind(id).first();
      await syncCampaignConfig(fixture.env.DOMAIN_CONFIG_CACHE, { ...row, id });
      await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, id);
    }
  }
  async function click() {
    const token = await ct3.sign({ ...fixture.root, sourceId: "9" }, runtimeSecret);
    return app.request(
      `${runtimeOrigin}/c/${token}?keyword=root-keyword&sub_id_1=root-sub`,
      {
        headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "1.2.3.4" },
      },
      fixture.env,
    );
  }
  const points = () => fixture.writeClick.mock.calls.map(([point]) => point);
  async function delivered(response: Response) {
    expect(response.status).toBe(302);
    const url = new URL(response.headers.get("location")!);
    expect(putAttribution).toHaveBeenCalledOnce();
    const attribution = putAttribution.mock.calls[0][0];
    expect(decodeOutboundSubIdToUuid(url.searchParams.get("subid")!)).toBe(attribution.clickId);
    expect(attribution).toMatchObject({ sourceId: "9", offerId: "4" });
    expect(url.searchParams.get("cost")).toBe("1.25");
    expect(url.searchParams.get("source")).toBe("9");
    expect(url.searchParams.get("keyword")).toBe("root-keyword");
    expect(url.searchParams.get("sub_id_1")).toBe("root-sub");
    return attribution;
  }

  it("does not transfer suppressed original cost to the terminal Campaign", async () => {
    await fixture.DB.prepare("UPDATE flows SET collect_clicks=0 WHERE id=2").run();
    await publish();
    const token = await delivered(await click());
    expect(token).toMatchObject({ campaignId: "6", flowId: "7" });
    expect(points()).toHaveLength(1);
    expect(points()[0].indexes).toEqual(["6"]);
    expect(points()[0].doubles).toEqual([
      1,
      0,
      0,
      1,
      0,
      0,
      expect.any(Number),
      8,
      0,
      0,
      302,
      expect.any(Number),
      1,
      // #1187 d14–d16 分段耗时（交付路径必写；值来自已有 ph-* 检查点，不做精确断言）
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
    ]);
    expect(points()[0].blobs[0]).toBe(token.clickId);
    expect(unique).toHaveBeenCalledTimes(1);
  });

  it("retains the parent entry observation when a valid terminal Campaign cannot deliver capacity", async () => {
    await fixture.DB.prepare(
      "UPDATE offers SET conversion_cap_enabled=1,daily_cap=0,alternative_offer_id=NULL WHERE id=4",
    ).run();
    const response = await click();
    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
    expect(points()).toHaveLength(1);
    expect(points()[0].indexes).toEqual(["1"]);
    // parent 观察行不是本 Campaign 的交付响应 → 分段耗时 0 = 未采集（口径见 src/lib/ae.ts）。
    expect(points()[0].doubles).toEqual([
      1,
      1.25,
      0,
      1,
      0,
      0,
      expect.any(Number),
      8,
      0,
      0,
      0,
      expect.any(Number),
      0,
      0,
      0,
      0,
    ]);
    expect(points()[0].blobs[2]).toBe("2");
    expect(points()[0].blobs[4]).toBe("9");
    expect(points()[0].blobs[12]).toBe("root-sub");
    expect(points()[0].blobs[1]).toBe("");
    expect(points()[0].blobs[0]).not.toBe(fixture.root.clickId);
    expect(unique).toHaveBeenCalledTimes(1);
  });

  it("keeps one root/source through three Campaigns and charges only the original observation", async () => {
    fixture.DB.raw.exec(`
      UPDATE flows SET offer_id=NULL,action_type='send_to_campaign',action_payload='8' WHERE id=7;
      INSERT INTO campaigns(id,name,cost,default_offer_id,default_source_id) VALUES(8,'Terminal',123,'4','77');
      INSERT INTO flows(id,campaign_id,name,offer_id) VALUES(9,'8','Terminal flow','4');
    `);
    await fixture.DB.prepare("UPDATE campaigns SET parameters=? WHERE id=8").bind(parameters).run();
    await publish(["1", "6", "8"]);
    const token = await delivered(await click());
    expect(token).toMatchObject({ campaignId: "8", flowId: "9" });
    expect(points()).toHaveLength(3);
    expect(points().map((point) => point.indexes[0])).toEqual(["1", "6", "8"]);
    expect(points().map((point) => point.doubles[1])).toEqual([1.25, 0, 0]);
    expect(points().map((point) => point.blobs[2])).toEqual(["2", "7", "9"]);
    expect(points().map((point) => point.blobs[0])).toEqual([token.clickId, token.clickId, token.clickId]);
    expect(points().map((point) => point.blobs[4])).toEqual(["9", "9", "9"]);
    expect(points().map((point) => point.blobs[12])).toEqual(["root-sub", "root-sub", "root-sub"]);
    expect(points().map((point) => point.doubles[0])).toEqual([1, 1, 1]);
    expect(unique).toHaveBeenCalledTimes(1);
    // #455：访客级 DO 分片带 colo 后缀（测试请求无 cf.colo → unknown），仍是同一个分片。
    expect(idFromName.mock.calls).toEqual([["1|unknown"]]);
    expect(getShard).toHaveBeenCalledTimes(1);
  });

  it("publishes only a blocked observation when the target blacklist rejects the request", async () => {
    await fixture.DB.prepare("UPDATE campaigns SET blacklist=? WHERE id=6")
      .bind(JSON.stringify([{ type: "ip", value: "1.2.3.4" }]))
      .run();
    await publish();
    expect((await click()).status).toBe(404);
    expect(fixture.writeClick).toHaveBeenCalledTimes(1);
    const point = fixture.writeClick.mock.calls[0][0];
    expect(point.indexes[0]).toBe("6:blocked");
    expect(point.doubles[9]).toBe(1);
    expect(fixture.writeProgression).not.toHaveBeenCalled();
  });

  it("continues navigation without any DO or AE access when collection privacy is disabled", async () => {
    await fixture.DB.prepare("INSERT OR REPLACE INTO app_settings(key,value) VALUES('privacy',?)")
      .bind(JSON.stringify({ allowCollectingData: false }))
      .run();
    await delivered(await click());
    // 归因落库与采集开关无关（emitOutboundSubId 始终持久化），但唯一性 DO 与 AE 不参与。
    expect(putAttribution).toHaveBeenCalledOnce();
    expect(idFromName).not.toHaveBeenCalled();
    expect(getShard).not.toHaveBeenCalled();
    expect(unique).not.toHaveBeenCalled();
    expect(fixture.writeClick).not.toHaveBeenCalled();
    expect(fixture.writeProgression).not.toHaveBeenCalled();
  });
});
