import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env } from "../types";
import { createCtaRouter, createHostedMiddlewareRouter } from "./cta";
import { mintCtaBeaconToken } from "../lib/cta-beacon-token";
import { mergeVisitorAttr, mintVisitorAttrCookie, VISITOR_COOKIE_NAME } from "../lib/visitor-session-cookie";
import { deleteKvKey, resetKvCacheL0 } from "../infra/cache";
import { runtimeSettingsKey } from "../lib/runtime-settings";
import { signCtaToken } from "../lib/cta-token";
import { PROGRESSION_SCHEMA } from "../../shared/progression-contract";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";
import {
  independentFixture,
  runtimeClick,
  runtimeOrigin,
  runtimeSecret,
} from "../lib/testing/independent-runtime-fixture";

let fixture: Awaited<ReturnType<typeof independentFixture>> | undefined;
afterEach(() => {
  fixture?.DB.close();
  fixture = undefined;
  resetKvCacheL0();
});
async function setup(stage: "before_click" | "after_click" = "after_click") {
  fixture = await independentFixture(stage);
  const issuedAt = Math.floor(Date.now() / 1000);
  const token = await signCtaToken(
    {
      v: 1,
      purpose: "landing-cta",
      aud: runtimeOrigin,
      campaignId: "1",
      flowId: "2",
      schemaRevision: fixture.version.schemaRevision,
      flowVersionId: fixture.version.flowVersionId,
      landingId: "3",
      landingVersionId: fixture.landing.contentHash,
      rootClickId: runtimeClick,
      nonce: crypto.randomUUID(),
      stage,
      ...(stage === "before_click" ? { chosenOfferId: "4" } : {}),
      sourceId: "",
      macros: { cost: "1.25", keyword: "signed-entry" },
      privacy: true,
      collectClicks: true,
      issuedAt,
      expiresAt: issuedAt + 3600,
    },
    runtimeSecret,
  );
  const gate = vi.fn().mockResolvedValue("business:runtime-v1");
  const putAttribution = vi.fn().mockResolvedValue("captured");
  fixture.env.CLICK_CONTEXT_DO = {
    idFromName: (name: string) => name,
    get: () => ({ putAttribution }),
  } as unknown as Env["CLICK_CONTEXT_DO"];
  const app = new Hono<{ Bindings: Env }>().route("/cta", createCtaRouter({ captureGeneration: gate }));
  return { f: fixture, token, app, gate, putAttribution };
}
describe("GET /cta/:capability", () => {
  it.each(["before_click", "after_click"] as const)(
    "continues %s once per request without entry or uniqueness writes",
    async (stage) => {
      const { f, token, app, putAttribution } = await setup(stage);
      const response = await app.request(
        `${runtimeOrigin}/cta/${token}?cost=900&keyword=untrusted`,
        { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36" } },
        f.env,
      );
      expect(response.status).toBe(302);
      const url = new URL(response.headers.get("Location")!);
      expect(url.searchParams.get("cost")).toBe("1.25");
      expect(url.searchParams.get("keyword")).toBe("signed-entry");
      expect(decodeOutboundSubIdToUuid(url.searchParams.get("subid")!)).toBe(runtimeClick);
      expect(putAttribution).toHaveBeenCalledOnce();
      expect(putAttribution.mock.calls[0][0]).toMatchObject({
        clickId: runtimeClick,
        campaignId: "1",
        flowId: "2",
        offerId: "4",
        landingId: "3",
        sourceId: "",
      });
      expect(f.writeClick).not.toHaveBeenCalled();
      expect(f.unique).not.toHaveBeenCalled();
      expect(f.writeProgression).toHaveBeenCalledTimes(1);
      expect(f.writeProgression.mock.calls[0][0].blobs[1]).toBe("offer_visit");
    },
  );
  it("rejects tampering, wrong origin and malformed/duplicate capability without D1 or producer access", async () => {
    const { f, token, app } = await setup();
    const prepare = vi.spyOn(f.DB, "prepare");
    for (const url of [
      `${runtimeOrigin}/cta/bogus`,
      `${runtimeOrigin}/cta/${token}x`,
      `https://other.example/cta/${token}`,
    ]) {
      expect((await app.request(url, {}, f.env)).status).toBe(422);
    }
    expect(prepare).not.toHaveBeenCalled();
    expect(f.writeProgression).not.toHaveBeenCalled();
  });
  it("fails closed when bindings/query are unavailable, without exposing storage detail", async () => {
    const { f, token, app } = await setup();
    vi.spyOn(f.DB, "prepare").mockImplementation(() => {
      throw new Error("secret storage SQL");
    });
    const response = await app.request(`${runtimeOrigin}/cta/${token}`, {}, f.env);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("secret storage");
    expect(f.writeProgression).not.toHaveBeenCalled();
  });
  it("default missing capture authority still navigates without producing business events", async () => {
    const { f, token } = await setup();
    const app = new Hono<{ Bindings: Env }>().route("/cta", createCtaRouter());
    expect((await app.request(`${runtimeOrigin}/cta/${token}`, {}, f.env)).status).toBe(302);
    expect(f.writeProgression).not.toHaveBeenCalled();
  });
  it("#1746 PR 2.4b: unexpected binding exception returns 503 and logs error instead of 404", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { f, token } = await setup();
    const app = new Hono<{ Bindings: Env }>().route(
      "/cta",
      createCtaRouter({
        binding: async () => {
          throw new Error("internal binding boom");
        },
      }),
    );
    const res = await app.request(`${runtimeOrigin}/cta/${token}`, {}, f.env);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("internal binding boom");
    expect(errSpy).toHaveBeenCalledWith(expect.objectContaining({ event: "cta_continuation_unexpected_error" }));
    errSpy.mockRestore();
  });
});

describe("POST /cta/beacon", () => {
  it("accepts valid beacon payload and writes PROGRESSION_AE non-blockingly via waitUntil", async () => {
    const { f, app } = await setup();
    const pending: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        pending.push(promise);
      }),
      passThroughOnException: vi.fn(),
    } as unknown as ExecutionContext;

    const response = await app.request(
      `${runtimeOrigin}/cta/beacon`,
      {
        method: "POST",
        headers: {
          "Content-Type": "text/plain;charset=UTF-8",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36",
        },
        body: JSON.stringify({
          click_id: runtimeClick,
          offer_id: "12",
          campaign_id: "5",
          landing_id: "3",
        }),
      },
      f.env,
      executionCtx,
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("X-Beacon-Accepted")).toBe("1");
    expect(executionCtx.waitUntil).toHaveBeenCalledTimes(1);
    await Promise.all(pending);

    expect(f.writeProgression).toHaveBeenCalledTimes(1);
    const point = f.writeProgression.mock.calls[0][0];
    expect(point.indexes).toEqual(["5"]);
    expect(point.blobs[0]).toBe(PROGRESSION_SCHEMA);
    expect(point.blobs[1]).toBe("offer_visit");
    expect(point.blobs[3]).toBe(runtimeClick);
    expect(point.blobs[5]).toBe("3");
    expect(point.blobs[6]).toBe("12");
    expect(point.blobs[11]).toBe("beacon:direct-v1");
    expect(point.doubles).toEqual([1, 1]);
  });

  it("uses encodeProgressionEvent when full schema fields including flow_id are present", async () => {
    const { f, app } = await setup();
    const pending: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        pending.push(promise);
      }),
      passThroughOnException: vi.fn(),
    } as unknown as ExecutionContext;

    const response = await app.request(
      `${runtimeOrigin}/cta/beacon`,
      {
        method: "POST",
        body: JSON.stringify({
          click_id: runtimeClick,
          offer_id: "12",
          campaign_id: "5",
          flow_id: "2",
          landing_id: "3",
        }),
      },
      f.env,
      executionCtx,
    );

    expect(response.status).toBe(204);
    await Promise.all(pending);
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
    expect(f.writeProgression.mock.calls[0][0].blobs[4]).toBe("2");
  });

  it("never throws or blocks 204 when PROGRESSION_AE write fails or executionCtx is missing", async () => {
    const { f, app } = await setup();
    f.writeProgression.mockImplementation(() => {
      throw new Error("AE unavailable");
    });

    const response = await app.request(
      `${runtimeOrigin}/cta/beacon`,
      {
        method: "POST",
        body: JSON.stringify({ click_id: runtimeClick, offer_id: "12", campaign_id: "5" }),
      },
      f.env,
    );

    expect(response.status).toBe(204);
    expect(response.headers.get("X-Beacon-Accepted")).toBe("1");
    await Promise.resolve();
  });

  it("ignores malformed or missing click_id payloads without writing PROGRESSION_AE", async () => {
    const { f, app } = await setup();
    for (const body of ["not-json", JSON.stringify({ offer_id: "12" }), JSON.stringify({ click_id: "   " })]) {
      const res = await app.request(`${runtimeOrigin}/cta/beacon`, { method: "POST", body }, f.env);
      expect(res.status).toBe(204);
      expect(res.headers.get("X-Beacon-Accepted")).toBeNull();
    }
    await Promise.resolve();
    expect(f.writeProgression).not.toHaveBeenCalled();
  });

  it("writes CLICK_AE outbound_click with inherited _tc_attr and clientBotFlags only when sig is valid", async () => {
    const { f, app } = await setup();
    const clickWrite = vi.fn();
    const env = { ...f.env, CLICK_AE: { writeDataPoint: clickWrite } };
    const clickId = "a1b2c3d4e5.m1abc2def3xyz987654";
    const sig = await mintCtaBeaconToken(env, {
      clickId,
      campaignId: "59",
      landingId: "42",
      offerId: "77",
      fromC: false,
    });
    const attrState = mergeVisitorAttr(null, {
      entry: { gclid: "G_AD_1", externalId: "EXT_1", sourceId: "9", sub1: "kw1", campaignId: "59" },
      landingId: "A",
      nowSec: 100,
    });
    const attrCookie = (await mintVisitorAttrCookie(
      env,
      mergeVisitorAttr(attrState, { landingId: "D", nowSec: 120 }),
      true,
    ))!.split(";")[0];

    // 1. Unsigned beacon must NOT write to CLICK_AE
    const pending1: Promise<unknown>[] = [];
    const ctx1 = { waitUntil: (p: Promise<unknown>) => void pending1.push(p) } as unknown as ExecutionContext;
    await app.request(
      `${runtimeOrigin}/cta/beacon`,
      { method: "POST", body: JSON.stringify({ click_id: clickId, offer_id: "77", campaign_id: "59" }) },
      env,
      ctx1,
    );
    await Promise.all(pending1);
    expect(clickWrite).not.toHaveBeenCalled();

    // 2. Signed beacon writes CLICK_AE with inherited params, trail, and mark-only clientBotFlags
    const pending2: Promise<unknown>[] = [];
    const ctx2 = { waitUntil: (p: Promise<unknown>) => void pending2.push(p) } as unknown as ExecutionContext;
    const res = await app.request(
      `${runtimeOrigin}/cta/beacon`,
      {
        method: "POST",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36",
          Cookie: `${VISITOR_COOKIE_NAME}=vid_test99; ${attrCookie}`,
        },
        body: JSON.stringify({
          click_id: clickId,
          sig,
          campaign_id: "999",
          offer_id: "888",
          bot: { wd: true, hl: false, dwellMs: 50, hasPointer: false, fastClick: true },
        }),
      },
      env,
      ctx2,
    );
    expect(res.status).toBe(204);
    await Promise.all(pending2);
    expect(clickWrite).toHaveBeenCalledTimes(1);
    const point = clickWrite.mock.calls[0][0];
    // Signed token campaignId/offerId/landingId win over forged body fields
    expect(point.indexes[0]).toBe("59");
    expect(point.blobs[0]).toBe(clickId);
    expect(point.blobs[1]).toBe("77");
    expect(point.blobs[3]).toBe("42");
    expect(point.blobs[4]).toBe("9"); // inherited sourceId
    // Client bot probe is strictly mark-only: canonical blob10 isBot stays "0"
    expect(point.blobs[9]).toBe("0");
    expect(point.doubles[12]).toBe(11); // OUTBOUND_ACTION_CODES.outbound_click
    expect(point.blobs[19]).toContain("outbound_click");
    expect(point.blobs[19]).toContain("vid_test99");
    expect(point.blobs[19]).toContain("webdriver");
  });

  it("persists lp_engagement (dwellMs, scrollPct, eventCount, microActions) to PROGRESSION_AE without polluting CLICK_AE", async () => {
    const { f, app } = await setup();
    const clickWrite = vi.fn();
    const env = { ...f.env, CLICK_AE: { writeDataPoint: clickWrite } };
    const clickId = "b1c2d3e4f5.m2abc2def3xyz987654";
    const sig = await mintCtaBeaconToken(env, {
      clickId,
      campaignId: "59",
      landingId: "42",
      offerId: "77",
      fromC: true,
    });
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as unknown as ExecutionContext;
    const res = await app.request(
      `${runtimeOrigin}/cta/beacon`,
      {
        method: "POST",
        body: JSON.stringify({
          event_type: "lp_engagement",
          click_id: clickId,
          sig,
          engagement: {
            dwellMs: 18400,
            scrollPct: 82,
            eventCount: 5,
            microActions: ["quiz_step", "faq_toggle", "coupon_copy"],
          },
        }),
      },
      env,
      ctx,
    );
    expect(res.status).toBe(204);
    await Promise.all(pending);
    // Must NEVER write lp_engagement to CLICK_AE (would inflate total clicks & break reconciliation)
    expect(clickWrite).not.toHaveBeenCalled();
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
    const point = f.writeProgression.mock.calls[0][0];
    expect(point.indexes).toEqual(["59"]);
    expect(point.blobs[1]).toBe("lp_engagement");
    expect(point.blobs[3]).toBe(clickId);
    expect(point.blobs[5]).toBe("42");
    expect(point.doubles).toEqual([18400, 82, 5]);
    expect(point.blobs[17]).toContain('"dwellMs":18400');
    expect(point.blobs[17]).toContain('"scrollPct":82');
    expect(point.blobs[17]).toContain('"eventCount":5');
    expect(point.blobs[17]).toContain('"quiz_step"');
  });
});

describe("F-07: middleware cache keys & deleteKvKey invalidation", () => {
  it("writes middleware:target-hosts:v1 & middleware:landing:<id>:v1 and invalidates via deleteKvKey", async () => {
    const { f } = await setup();
    const domainStore = new Map<string, string>();
    const landingStore = new Map<string, string>();
    const makeKv = (store: Map<string, string>) =>
      ({
        get: async (k: string) => store.get(k) ?? null,
        put: async (k: string, v: string) => {
          store.set(k, v);
        },
        delete: async (k: string) => {
          store.delete(k);
        },
      }) as unknown as KVNamespace;

    f.env.DOMAIN_CONFIG_CACHE = makeKv(domainStore);
    f.env.LANDING_PAGE_CACHE = makeKv(landingStore);
    await f.env.DOMAIN_CONFIG_CACHE.put(
      runtimeSettingsKey(f.env),
      JSON.stringify({
        main: {
          middlewareRoutingRules: [
            {
              id: "r1",
              name: "Rule 1",
              enabled: true,
              filters: "",
              variants: [{ id: "v1", name: "V1", weight: 100, mode: "landing_page", landingId: "3" }],
            },
          ],
        },
      }),
    );

    const mwApp = new Hono<{ Bindings: Env }>().route("/lp-go", createHostedMiddlewareRouter());
    const res = await mwApp.request(
      `${runtimeOrigin}/lp-go?url=${encodeURIComponent("https://offer.example/path?keep=1")}`,
      {},
      f.env,
    );
    expect(res.status).toBe(200);
    expect(domainStore.has("middleware:target-hosts:v1")).toBe(true);
    expect(landingStore.has("middleware:landing:3:v1")).toBe(true);

    await deleteKvKey(f.env.DOMAIN_CONFIG_CACHE, "middleware:target-hosts:v1");
    await deleteKvKey(f.env.LANDING_PAGE_CACHE, "middleware:landing:3:v1");
    expect(domainStore.has("middleware:target-hosts:v1")).toBe(false);
    expect(landingStore.has("middleware:landing:3:v1")).toBe(false);
  });
});
