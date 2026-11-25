import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { UniqueShard } from "../durable/UniqueShard";
import { independentFixture, runtimeOrigin, runtimeSecret } from "../lib/testing/independent-runtime-fixture";
import { createCt3 } from "../lib/ct3";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";
import { syncCampaignConfig } from "../lib/campaign-config";
import { syncCampaignFlows } from "../lib/flow-config";
import { VISITOR_COOKIE_NAME } from "../lib/visitor-binding";

// HTMLRewriter itself has a separate actual-workerd suite; this fixture exposes the signed href.
vi.mock("../lib/landing-cta", () => ({
  rewriteLandingCta: (html: string, url: string) => new Response(JSON.stringify({ html, url })),
}));

describe("Campaign browser affinity through entry and CTA", () => {
  let f: Awaited<ReturnType<typeof independentFixture>>;
  let shard: UniqueShard;
  const putAttribution = vi.fn();
  const ct3 = createCt3();
  beforeEach(async () => {
    f = await independentFixture("after_click");
    f.DB.withSession = vi.fn(() => ({ prepare: f.DB.prepare.bind(f.DB), batch: f.DB.batch.bind(f.DB) }));
    f.DB.raw.exec(`UPDATE campaigns SET bind_visitors='slo' WHERE id=1;
      UPDATE flows SET offer_selection='after_click' WHERE id=2;
      INSERT INTO flow_landing_pool(flow_id,landing_id) VALUES(2,3);
      INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES(2,4),(2,5);`);
    const values = new Map<string, string>();
    f.env.DOMAIN_CONFIG_CACHE = {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => {
        values.set(key, value);
      },
      delete: async (key: string) => {
        values.delete(key);
      },
    } as unknown as KVNamespace;
    const stored = new Map<string, unknown>();
    let alarm: number | null = null;
    const storage = {
      getAlarm: async () => alarm,
      setAlarm: async (time: number) => {
        alarm = time;
      },
      get: async (key: string) => stored.get(key),
      put: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
      delete: async (key: string) => stored.delete(key),
      list: async (options: { prefix: string; startAfter?: string; limit: number }) =>
        new Map(
          [...stored]
            .filter(([key]) => key.startsWith(options.prefix) && key > (options.startAfter ?? ""))
            .sort(([a], [b]) => a.localeCompare(b))
            .slice(0, options.limit),
        ),
      transaction: async <T>(operation: (txn: DurableObjectTransaction) => Promise<T>) =>
        operation(storage as unknown as DurableObjectTransaction),
    };
    shard = new UniqueShard({ storage, id: { name: "1" } } as never, f.env as never);
    f.env.UNIQUE_DO = { idFromName: (name: string) => name, get: () => shard } as unknown as DurableObjectNamespace;
    putAttribution.mockReset().mockResolvedValue({ status: "captured" });
    f.env.CLICK_CONTEXT_DO = {
      idFromName: (name: string) => name,
      get: () => ({ putAttribution }),
    } as unknown as DurableObjectNamespace;
    await publish();
  });
  afterEach(() => {
    f.DB.close();
    vi.restoreAllMocks();
  });
  async function publish() {
    const row = await f.DB.prepare("SELECT * FROM campaigns WHERE id=1").first();
    await syncCampaignConfig(f.env.DOMAIN_CONFIG_CACHE, { ...row, id: "1" });
    await syncCampaignFlows(f.env.DOMAIN_CONFIG_CACHE, f.DB, "1");
  }
  async function entry(cookie = "") {
    const token = await ct3.sign({ ...f.root, flowId: "" }, runtimeSecret);
    const response = await app.request(`${runtimeOrigin}/c/${token}`, { headers: { cookie } }, f.env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { url: string };
    const nextCookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${VISITOR_COOKIE_NAME}=`))
      ?.split(";")[0];
    return { body, cookie: nextCookie ?? cookie };
  }
  async function continuation(url: string, cookie: string) {
    const response = await app.request(url, { headers: { cookie } }, f.env);
    expect(response.status).toBe(302);
    const target = new URL(response.headers.get("location")!);
    expect(putAttribution).toHaveBeenCalled();
    const attribution = putAttribution.mock.calls.at(-1)![0];
    expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(attribution.clickId);
    return attribution;
  }

  it("slo binds at After CTA, reuses the original Offer and never adds an entry at CTA", async () => {
    const bundle = vi.spyOn(shard, "selectVisitorBundle");
    const unique = vi.spyOn(shard, "isUnique");
    const first = await entry();
    expect(first.cookie).toContain(`${VISITOR_COOKIE_NAME}=`);
    expect(bundle.mock.calls.at(-1)![0]).toMatchObject({ stage: "entry", proposedOfferId: "" });
    const firstTarget = await continuation(first.body.url, first.cookie);
    expect(bundle.mock.calls.at(-1)![0].stage).toBe("cta");
    const second = await entry(first.cookie);
    const secondTarget = await continuation(second.body.url, second.cookie);
    expect(secondTarget).toMatchObject({ landingId: firstTarget.landingId, offerId: firstTarget.offerId });
    expect(secondTarget.clickId).not.toBe(firstTarget.clickId);
    expect(f.writeClick).toHaveBeenCalledTimes(2);
    expect(unique).toHaveBeenCalledTimes(2);
    expect(f.writeProgression).not.toHaveBeenCalled(); // No deployment authority was enrolled.
  });

  it("ignores invalid CTA cookies instead of creating a new persistent visitor bundle", async () => {
    const first = await entry();
    const bundle = vi.spyOn(shard, "selectVisitorBundle");
    await continuation(first.body.url, `${VISITOR_COOKIE_NAME}=invalid`);
    expect(bundle).not.toHaveBeenCalled();
    expect(f.writeClick).toHaveBeenCalledTimes(1);
  });
});
