import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env } from "../types";
import { createCtaRouter } from "./cta";
import { encryptExternalCtaToken, signCtaDeliveryToken, type CtaDeliveryTokenPayload } from "../lib/cta-token";
import { saveFlowDeliveryVersion, saveLandingDeliveryVersion } from "../lib/runtime-delivery-versions";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";
import {
  independentFixture,
  runtimeClick,
  runtimeOrigin,
  runtimeSecret,
  runtimeHtml,
} from "../lib/testing/independent-runtime-fixture";

const fixtures: Awaited<ReturnType<typeof independentFixture>>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) f.DB.close();
});

async function fixture(
  mode: "paired" | "independent",
  stage: "before_click" | "after_click",
  kind: "local" | "redirect",
) {
  const f = await independentFixture(stage);
  fixtures.push(f);
  const putAttribution = vi.fn().mockResolvedValue("captured");
  f.env.CLICK_CONTEXT_DO = {
    idFromName: (name: string) => name,
    get: () => ({ putAttribution }),
  } as unknown as Env["CLICK_CONTEXT_DO"];
  await f.DB.prepare("UPDATE flows SET landing_offer_mode=?,offer_selection=?,schema_type='landings' WHERE id=2")
    .bind(mode, stage)
    .run();
  f.DB.exec(`INSERT INTO app_settings(key,value) VALUES('privacy','{"allowCollectingData":true}')`);
  if (kind === "redirect")
    f.DB.exec(
      "UPDATE landings SET type='redirect',html=NULL,url='https://landing.example/page',redirect_type='double_meta' WHERE id=3",
    );
  const landing = await saveLandingDeliveryVersion(f.DB, {
    v: 2,
    landingId: "3",
    delivery:
      kind === "local"
        ? { kind, html: runtimeHtml, cta: { kind: "anchor_href", placeholder: "{offer}" } }
        : {
            kind,
            url: "https://landing.example/page",
            redirectType: "double_meta",
            cta: { kind: "external_query", parameter: "_cta" },
          },
  });
  const base = {
    v: 2,
    mode,
    campaignId: "1",
    flowId: "2",
    schemaRevision: f.version.schemaRevision,
    offerSelection: stage,
  };
  const version = await saveFlowDeliveryVersion(
    f.DB,
    mode === "paired"
      ? {
          ...base,
          pairs: [
            {
              rowId: "row:0",
              landingId: "3",
              landingVersionId: landing.landingVersionId,
              offerId: "4",
              weight: 100,
              position: 0,
            },
          ],
        }
      : {
          ...base,
          landingPool: [{ landingId: "3", landingVersionId: landing.landingVersionId, weight: 100, position: 0 }],
          offerPool: [{ offerId: "4", weight: 100, position: 0 }],
        },
  );
  const issuedAt = Math.floor(Date.now() / 1000);
  const capability: CtaDeliveryTokenPayload = {
    v: 2,
    mode,
    purpose: "landing-cta",
    aud: runtimeOrigin,
    campaignId: "1",
    flowId: "2",
    schemaRevision: version.schemaRevision,
    flowVersionId: version.flowVersionId,
    landingId: "3",
    landingVersionId: landing.landingVersionId,
    rootClickId: runtimeClick,
    nonce: crypto.randomUUID(),
    stage,
    ...(stage === "before_click" ? { chosenOfferId: "4" } : {}),
    sourceId: "",
    macros: { cost: "1.25", keyword: "original-entry" },
    privacy: true,
    collectClicks: true,
    issuedAt,
    expiresAt: issuedAt + 3600,
  };
  const token = await (kind === "local" ? signCtaDeliveryToken : encryptExternalCtaToken)(capability, runtimeSecret);
  const gate = vi.fn().mockResolvedValue("business:runtime-v2");
  const binding = vi.fn().mockResolvedValue(undefined);
  const app = new Hono<{ Bindings: Env }>().route("/cta", createCtaRouter({ captureGeneration: gate, binding }));
  return { ...f, token, capability, app, gate, binding, putAttribution };
}

describe("delivery v2 continuation HTTP boundary", () => {
  for (const mode of ["paired", "independent"] as const)
    for (const stage of ["before_click", "after_click"] as const)
      it.each(["local", "redirect"] as const)(
        `${mode} ${stage} %s retains original attribution and records no new entry`,
        async (kind) => {
          const f = await fixture(mode, stage, kind);
          const response = await f.app.request(`${runtimeOrigin}/cta/${f.token}?cost=999&offer_id=5`, {}, f.env);
          expect(response.status).toBe(302);
          expect(response.headers.get("cache-control")).toContain("no-store");
          expect(response.headers.get("referrer-policy")).toBe("no-referrer");
          expect(response.headers.get("set-cookie")).toBeNull();
          const target = new URL(response.headers.get("location")!);
          expect(target.hostname).toBe("offer.example");
          expect(target.searchParams.get("cost")).toBe("1.25");
          expect(target.searchParams.get("keyword")).toBe("original-entry");
          expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(runtimeClick);
          expect(f.putAttribution).toHaveBeenCalledOnce();
          expect(f.putAttribution.mock.calls[0][0]).toMatchObject({
            clickId: runtimeClick,
            campaignId: "1",
            flowId: "2",
            landingId: "3",
            offerId: "4",
          });
          expect(f.writeClick).not.toHaveBeenCalled();
          expect(f.unique).not.toHaveBeenCalled();
          expect(f.writeProgression).toHaveBeenCalledTimes(1);
        },
      );

  it.each(["local", "redirect"] as const)(
    "rejects a correctly authenticated token using the wrong %s transport",
    async (kind) => {
      const f = await fixture("paired", "after_click", kind);
      const wrong = await (kind === "local" ? encryptExternalCtaToken : signCtaDeliveryToken)(
        f.capability,
        runtimeSecret,
      );
      const response = await f.app.request(`${runtimeOrigin}/cta/${wrong}`, {}, f.env);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(f.writeClick).not.toHaveBeenCalled();
      expect(f.writeProgression).not.toHaveBeenCalled();
    },
  );

  it("authenticates before capture, affinity or storage access and keeps errors opaque", async () => {
    const f = await fixture("paired", "after_click", "redirect");
    const prepare = vi.spyOn(f.DB, "prepare");
    for (const url of [
      `${runtimeOrigin}/cta/${f.token}x`,
      `https://wrong.example/cta/${f.token}`,
      `${runtimeOrigin}/cta/cte2.invalid.payload`,
    ]) {
      const response = await f.app.request(url, {}, f.env);
      expect(response.status).toBe(422);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(await response.text()).not.toContain(f.token);
    }
    expect(prepare).not.toHaveBeenCalled();
    expect(f.gate).not.toHaveBeenCalled();
    expect(f.binding).not.toHaveBeenCalled();
  });

  it("uses a separate authenticated double-meta bridge with no allocation or observations", async () => {
    const f = await fixture("paired", "after_click", "redirect");
    const modulePath = "./cta";
    const { createLandingBridgeRouter } = await import(modulePath);
    expect(createLandingBridgeRouter).toBeTypeOf("function");
    const app = new Hono<{ Bindings: Env }>().route("/lp-redirect", createLandingBridgeRouter());
    const response = await app.request(`${runtimeOrigin}/lp-redirect/${f.token}`, {}, f.env);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('content="0;url=https://landing.example/page?');
    expect(html).not.toContain("/lp-redirect/");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(f.writeClick).not.toHaveBeenCalled();
    expect(f.writeProgression).not.toHaveBeenCalled();
    expect(f.unique).not.toHaveBeenCalled();
    expect((await app.request(`${runtimeOrigin}/lp-redirect/${f.token}x`, {}, f.env)).status).toBe(422);
    await f.DB.prepare("UPDATE landings SET state='paused' WHERE id=3").run();
    expect((await app.request(`${runtimeOrigin}/lp-redirect/${f.token}`, {}, f.env)).status).toBe(404);
  });
});
