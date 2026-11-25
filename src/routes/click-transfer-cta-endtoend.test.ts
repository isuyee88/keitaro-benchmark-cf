import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { click } from "./click";
import { createCtaRouter } from "./cta";
import { createCt3 } from "../lib/ct3";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";
import { saveFlowRuntimeVersion } from "../lib/runtime-versions";
import {
  independentFixture,
  runtimeRevision,
  runtimeOrigin,
  runtimeSecret,
} from "../lib/testing/independent-runtime-fixture";

// The default vitest (Node) worker has no HTMLRewriter, so the HTML surface of landing-cta is
// asserted separately (src/lib/landing-cta.test.ts via workerd). Here we mock ONLY the render
// surface; the /cta capability token passed to it is still SIGNED by the real signCtaToken, so the
// end-to-end transfer -> signed CTA -> authenticated continuation round-trip remains genuine.
vi.mock("../lib/landing-cta", () => ({
  rewriteLandingCta: (_html: string, url: string) => new Response(JSON.stringify({ url })),
}));
vi.mock("../lib/progression-capture", () => ({ readTrustedCapture: vi.fn().mockResolvedValue(null) }));

const fixtures: Awaited<ReturnType<typeof independentFixture>>[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const f of fixtures.splice(0)) f.DB.close();
});

/**
 * #104 last-mile end-to-end combining the two remaining acceptance areas: "Send to Campaign 完整链路"
 * + "真实 CTA（landing CTA 签名与改写）" + "coverage-aware 统计隔离".
 *
 * Entry flow -> internal transfer -> terminal independent Landing whose `{offer}` CTA is signed to
 * `/cta/{token}` -> the visitor's CTA continuation redirects retaining the ORIGINAL root click
 * attribution. The CTA hop asserts the coverage invariant: LP/CTA events never add an entry
 * clicks/unique/cost observation (only a progression event).
 */
describe("Send to Campaign -> real signed landing CTA end to end", () => {
  it("transfers to a landing-capable Campaign and the CTA retains entry attribution without new entry clicks", async () => {
    const f = await independentFixture("before_click", false);
    fixtures.push(f);
    // Entry flow 2 now forwards to Campaign 6; Campaign 6 hosts an independent Landing flow 7 whose
    // `{offer}` CTA is restored by the signed `/cta/` rewrite.
    f.DB.exec(`
      UPDATE campaigns SET cost=1.25 WHERE id=1;
      INSERT INTO campaigns(id,name,cost,default_offer_id,default_source_id) VALUES(6,'Child',99,'4','88');
      UPDATE flows SET landing_offer_mode='paired', action_type='send_to_campaign', action_payload='6' WHERE id=2;
      INSERT INTO app_settings(key,value) VALUES('privacy','{"allowCollectingData":true}');
    `);
    await f.DB.prepare(
      "INSERT INTO flows(id,campaign_id,name,state,landing_offer_mode,schema_revision) VALUES(7,'6','Landing flow','active','independent',?)",
    )
      .bind(runtimeRevision)
      .run();
    await f.DB.prepare("INSERT INTO flow_landing_pool(flow_id,landing_id,weight,position) VALUES(7,3,100,0)").run();
    await f.DB.prepare("INSERT INTO flow_offer_pool(flow_id,offer_id,weight,position) VALUES(7,4,100,0)").run();
    // Same immutable Landing 3 runtime version drives flow 7 (independent before-click, local CTA).
    const terminalVersion = await saveFlowRuntimeVersion(f.DB, {
      v: 1,
      campaignId: "6",
      flowId: "7",
      schemaRevision: runtimeRevision,
      offerSelection: "before_click",
      landingPool: [{ landingId: "3", landingVersionId: f.landing.contentHash, weight: 100, position: 0 }],
      offerPool: [{ offerId: "4", weight: 100, position: 0 }],
    });
    expect(terminalVersion).toBeTruthy();

    const unique = vi.fn().mockResolvedValue({ isUnique: true });
    const putContext = vi.fn().mockResolvedValue({ status: "captured" });
    const putAttribution = vi.fn().mockResolvedValue({ status: "captured" });
    f.env.UNIQUE_DO = {
      idFromName: (name: string) => name,
      get: () => ({ isUnique: unique }),
    } as unknown as DurableObjectNamespace;
    f.env.CLICK_CONTEXT_DO = {
      idFromName: (name: string) => name,
      get: () => ({ putContext, putAttribution }),
    } as unknown as DurableObjectNamespace;
    const app = new Hono<{ Bindings: Env }>()
      .route("/c", click)
      .route("/cta", createCtaRouter({ binding: async () => undefined }));

    const ct3 = createCt3();
    const entry = await app.request(
      `${runtimeOrigin}/c/${await ct3.sign({ ...f.root, sourceId: "9" }, runtimeSecret)}`,
      { headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "1.2.3.4" } },
      f.env,
    );
    expect(entry.status).toBe(200);
    const ctaUrl = (JSON.parse(await entry.text()) as { url: string }).url;
    // The signed CTA is a real v1 capability bound to the tracker origin.
    expect(ctaUrl).toMatch(new RegExp(`^${runtimeOrigin.replace(/[.\\/]/g, "\\$&")}/cta/cta1\\.[A-Za-z0-9_.-]+$`));

    // Coverage: one entry (Campaign 1) + one terminal (Campaign 6) observation, a single uniqueness
    // run, and entry cost charged exactly once on the original Campaign.
    expect(f.writeClick).toHaveBeenCalledTimes(2);
    expect(f.writeClick.mock.calls.map(([point]) => point.indexes[0])).toEqual(["1", "6"]);
    expect(f.writeClick.mock.calls.map(([point]) => point.doubles[1])).toEqual([1.25, 0]);
    const rootClickId = f.writeClick.mock.calls[0][0].blobs[0];
    expect(new Set(f.writeClick.mock.calls.map(([point]) => point.blobs[0])).size).toBe(1);
    expect(unique).toHaveBeenCalledTimes(1);
    const clickWritesBeforeCta = f.writeClick.mock.calls.length;

    // Visitor follows the signed CTA: only offer continuation, no new entry clicks/unique/cost.
    const continuation = await app.request(
      `${ctaUrl}?cost=999&offer_id=5`,
      { headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "1.2.3.4" } },
      f.env,
    );
    expect(continuation.status).toBe(302);
    const offer = new URL(continuation.headers.get("location")!);
    expect(offer.hostname).toBe("offer.example");
    // Original entry click attribution survives the Campaign transfer AND the CTA hop.
    expect(decodeOutboundSubIdToUuid(offer.searchParams.get("subid")!)).toBe(rootClickId);
    expect(putAttribution).toHaveBeenCalledOnce();
    expect(putAttribution.mock.calls[0][0]).toMatchObject({
      clickId: rootClickId,
      campaignId: "6",
      flowId: "7",
      offerId: "4",
      landingId: "3",
    });

    // coverage-aware 统计隔离：CTA 传续不增加入口 clicks/unique/cost（progression 由独立的 capture
    // authority 单独承接，见 cta-delivery.test.ts 的授权证明）。
    expect(f.writeClick).toHaveBeenCalledTimes(clickWritesBeforeCta);
    expect(unique).toHaveBeenCalledTimes(1);
    expect(putContext).toHaveBeenCalledOnce();
  });
});
