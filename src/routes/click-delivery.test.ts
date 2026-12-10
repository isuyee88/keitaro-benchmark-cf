import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import * as live from "../lib/live-click-config";
import * as capacity from "../lib/offer-capacity";
import * as delivery from "../lib/landing-delivery-runtime";
import { toFlowConfig } from "../lib/flow-config";
import { buildCampaignConfig } from "../lib/campaign-config";
import { defaultRuntimeSettings } from "../lib/runtime-settings";
import { saveFlowDeliveryVersion, saveLandingDeliveryVersion } from "../lib/runtime-delivery-versions";
import { decryptExternalCtaToken, verifyCtaDeliveryToken } from "../lib/cta-token";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";
import {
  independentFixture,
  runtimeOrigin,
  runtimeSecret,
  runtimeHtml,
} from "../lib/testing/independent-runtime-fixture";
import { click } from "./click";
import { createCtaRouter, createLandingBridgeRouter } from "./cta";

vi.mock("../lib/landing-cta", () => ({
  rewriteLandingCta: (_html: string, url: string) => new Response(JSON.stringify({ url })),
}));
vi.mock("../lib/progression-capture", () => ({ readTrustedCapture: vi.fn().mockResolvedValue(null) }));
const fixtures: Awaited<ReturnType<typeof independentFixture>>[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const f of fixtures.splice(0)) f.DB.close();
});

async function setup(
  mode: "paired" | "independent",
  stage: "before_click" | "after_click",
  kind: "local" | "redirect",
  cookies = true,
  noLanding = false,
  binding?: "s" | "sl" | "slo",
) {
  const f = await independentFixture(stage, noLanding);
  fixtures.push(f);
  f.DB.exec(`UPDATE flows SET landing_offer_mode='${mode}',offer_selection='${stage}' WHERE id=2;
    INSERT INTO app_settings(key,value) VALUES('privacy','{"allowCollectingData":true}');`);
  if (binding)
    await f.DB.prepare(
      "UPDATE campaigns SET bind_visitors=?,binding_generation='delivery-controls-test',flow_rotation='weighted' WHERE id=1",
    )
      .bind(binding)
      .run();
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
  const identity = {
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
          ...identity,
          pairs: [
            {
              rowId: "row:0",
              landingId: noLanding ? "" : "3",
              landingVersionId: noLanding ? null : landing.landingVersionId,
              offerId: "4",
              weight: 100,
              position: 0,
            },
          ],
        }
      : {
          ...identity,
          landingPool: noLanding
            ? []
            : [{ landingId: "3", landingVersionId: landing.landingVersionId, weight: 100, position: 0 }],
          offerPool: [{ offerId: "4", weight: 100, position: 0 }],
        },
  );
  const campaign = (await f.DB.prepare("SELECT * FROM campaigns WHERE id=1").first()) as Record<string, unknown>;
  const flow = (await f.DB.prepare("SELECT * FROM flows WHERE id=2").first()) as Record<string, unknown>;
  const settings = defaultRuntimeSettings();
  // This suite isolates route dispatch/accounting from the separately tested live publication matcher.
  vi.spyOn(live, "loadLiveClickConfig").mockResolvedValue({
    campaign,
    campaignConfig: {
      ...buildCampaignConfig({ ...campaign, id: "1" })!,
      cost: 1.25,
      costModel: "cpc",
      costAuto: false,
    },
    flows: [{ ...toFlowConfig(flow), flowVersionId: version.flowVersionId, flowDeliveryVersion: 2 }],
    runtimeSettings: {
      ...settings,
      privacySnapshotConfirmed: !!binding,
      main: { ...settings.main, trackingCookies: cookies },
    },
    sourceAliases: {},
  } as Awaited<ReturnType<typeof live.loadLiveClickConfig>>);
  const isUnique = vi.fn().mockResolvedValue({ isUnique: true });
  const selectVisitorFlow = vi.fn().mockResolvedValue({ flowId: "2" });
  const selectVisitorBundle = vi.fn(async (choice: { proposedLandingId: string; proposedOfferId: string }) => ({
    landingId: choice.proposedLandingId,
    offerId: choice.proposedOfferId,
  }));
  f.env.UNIQUE_DO = {
    idFromName: () => "campaign",
    get: () => ({ isUnique, selectVisitorFlow, selectVisitorBundle }),
  } as unknown as Env["UNIQUE_DO"];
  const putContext = vi.fn().mockResolvedValue({ status: "captured" });
  if (binding)
    f.env.CLICK_CONTEXT_DO = {
      idFromName: () => "context",
      get: () => ({ putContext }),
    } as unknown as Env["CLICK_CONTEXT_DO"];
  f.env.DOMAIN_CONFIG_CACHE = { get: vi.fn().mockResolvedValue(null) } as unknown as KVNamespace;
  const app = new Hono<{ Bindings: Env }>()
    .route("/c", click)
    .route("/cta", createCtaRouter())
    .route("/lp-redirect", createLandingBridgeRouter());
  return { ...f, app, isUnique, selectVisitorFlow, selectVisitorBundle, putContext };
}

describe("v2 public entry route and accounting", () => {
  it.each(["allowed", "privacy disabled", "parent collection disabled", "primary unavailable"] as const)(
    "failed v2 terminal preserves only currently authorized parent raw context: %s",
    async (authority) => {
      const f = await setup("paired", "before_click", "redirect", true, false, "s");
      f.DB.exec(`INSERT INTO campaigns(id,name,state) VALUES(6,'Entry parent','active');
        INSERT INTO flows(id,campaign_id,name,state,action_type,action_payload)
          VALUES(7,'6','Send to child','active','send_to_campaign','1');
        UPDATE offers SET conversion_cap_enabled=1,daily_cap=0,alternative_offer_id=NULL WHERE id=4;`);
      const parentCampaign = (await f.DB.prepare("SELECT * FROM campaigns WHERE id=6").first()) as Record<
        string,
        unknown
      >;
      const parentFlow = (await f.DB.prepare("SELECT * FROM flows WHERE id=7").first()) as Record<string, unknown>;
      vi.mocked(live.loadLiveClickConfig).mockResolvedValueOnce({
        campaign: parentCampaign,
        campaignConfig: { ...buildCampaignConfig({ ...parentCampaign, id: "6" })!, cost: 1.25 },
        flows: [toFlowConfig(parentFlow)],
        runtimeSettings: { ...defaultRuntimeSettings(), privacySnapshotConfirmed: true },
        sourceAliases: {},
      } as Awaited<ReturnType<typeof live.loadLiveClickConfig>>);
      const resolveOffer = capacity.resolveCapacityOffer;
      const terminalFailure = vi.spyOn(capacity, "resolveCapacityOffer").mockImplementation(async (...args) => {
        const result = await resolveOffer(...args);
        expect(f.writeClick).toHaveBeenCalledOnce();
        expect(f.writeClick.mock.calls[0][0].indexes).toEqual(["6"]);
        expect(result).toBeNull();
        // Change authority only after runtime's initial primary controls and real terminal capacity failure.
        if (authority === "privacy disabled")
          f.DB.exec(`UPDATE app_settings SET value='{"allowCollectingData":false}' WHERE key='privacy'`);
        if (authority === "parent collection disabled") f.DB.exec("UPDATE flows SET collect_clicks=0 WHERE id=7");
        if (authority === "primary unavailable")
          f.DB.withSession = vi.fn(() => {
            throw new Error("Primary authorization unavailable after terminal failure");
          });
        return result;
      });
      const entry = await f.app.request(`${runtimeOrigin}/c/6`, {}, f.env);
      expect(entry.status).toBe(404);
      expect(await entry.text()).toBe("");
      expect(terminalFailure).toHaveBeenCalledOnce();
      expect(f.writeClick).toHaveBeenCalledOnce();
      expect(f.writeClick.mock.calls[0][0].indexes).toEqual(["6"]);
      expect(f.putContext).toHaveBeenCalledTimes(authority === "allowed" ? 1 : 0);
      if (authority === "allowed") expect(f.putContext.mock.calls[0][0]).toMatchObject({ campaignIds: ["6"] });
    },
  );

  it.each([
    "allowed",
    "privacy disabled",
    "parent collection disabled",
    "parent collection enabled",
    "primary unavailable",
  ] as const)("successful v2 terminal reauthorizes every observed parent raw context: %s", async (authority) => {
    const f = await setup("paired", "before_click", "redirect", true, false, "s");
    f.DB.exec(`INSERT INTO campaigns(id,name,state) VALUES(6,'Entry parent','active'),(8,'Middle parent','active');
      INSERT INTO flows(id,campaign_id,name,state,action_type,action_payload)
        VALUES(7,'6','Send to middle','active','send_to_campaign','8'),
          (9,'8','Send to terminal','active','send_to_campaign','1'),
          (10,'6','Unselected collecting sibling','active','send_to_campaign','1');`);
    if (authority === "parent collection enabled") f.DB.exec("UPDATE flows SET collect_clicks=0 WHERE id=7");
    for (const [campaignId, flowId] of [
      ["6", "7"],
      ["8", "9"],
    ]) {
      const campaign = (await f.DB.prepare("SELECT * FROM campaigns WHERE id=?").bind(campaignId).first()) as Record<
        string,
        unknown
      >;
      const flow = (await f.DB.prepare("SELECT * FROM flows WHERE id=?").bind(flowId).first()) as Record<
        string,
        unknown
      >;
      vi.mocked(live.loadLiveClickConfig).mockResolvedValueOnce({
        campaign,
        campaignConfig: buildCampaignConfig({ ...campaign, id: campaignId })!,
        flows: [toFlowConfig(flow)],
        runtimeSettings: { ...defaultRuntimeSettings(), privacySnapshotConfirmed: true },
        sourceAliases: {},
      } as Awaited<ReturnType<typeof live.loadLiveClickConfig>>);
    }
    const prepareEntry = delivery.prepareDeliveryEntry;
    const terminalSuccess = vi.spyOn(delivery, "prepareDeliveryEntry").mockImplementation(async (...args) => {
      const result = await prepareEntry(...args);
      expect(result.ok).toBe(true);
      expect(f.writeClick.mock.calls.map(([point]) => point.indexes)).toEqual(
        authority === "parent collection enabled" ? [["8"]] : [["6"], ["8"]],
      );
      // Revoke after the real terminal response succeeds, before route-level raw-context capture.
      if (authority === "privacy disabled")
        f.DB.exec(`UPDATE app_settings SET value='{"allowCollectingData":false}' WHERE key='privacy'`);
      if (authority === "parent collection disabled") f.DB.exec("UPDATE flows SET collect_clicks=0 WHERE id=7");
      if (authority === "parent collection enabled") f.DB.exec("UPDATE flows SET collect_clicks=1 WHERE id=7");
      if (authority === "primary unavailable")
        f.DB.withSession = vi.fn(() => {
          throw new Error("Primary authorization unavailable after terminal success");
        });
      return result;
    });
    const entry = await f.app.request(`${runtimeOrigin}/c/6`, {}, f.env);
    expect(entry.status).toBe(200);
    expect(terminalSuccess).toHaveBeenCalledOnce();
    const captures = authority !== "privacy disabled" && authority !== "primary unavailable";
    expect(f.putContext).toHaveBeenCalledTimes(captures ? 1 : 0);
    if (captures)
      expect(f.putContext.mock.calls[0][0]).toMatchObject({
        campaignIds: authority === "allowed" ? ["1", "6", "8"] : ["1", "8"],
      });
  });

  for (const mode of ["paired", "independent"] as const)
    it(`${mode} weighted affinity and raw context suppress uniqueness when current global privacy is disabled`, async () => {
      const f = await setup(mode, "after_click", "redirect", true, false, "s");
      f.DB.exec(`UPDATE app_settings SET value='{"allowCollectingData":false}' WHERE key='privacy'`);
      const entry = await f.app.request(`${runtimeOrigin}/c/1`, {}, f.env);
      expect(entry.status).toBe(200);
      expect(f.isUnique).not.toHaveBeenCalled();
    });

  for (const mode of ["paired", "independent"] as const)
    for (const binding of ["s", "sl", "slo"] as const) {
      it(`${mode} ${binding} weighted affinity and raw context execute while all current controls allow`, async () => {
        const f = await setup(mode, "after_click", "redirect", true, false, binding);
        const entry = await f.app.request(`${runtimeOrigin}/c/1`, {}, f.env);
        expect(entry.status).toBe(200);
        expect(f.isUnique).toHaveBeenCalledOnce();
        expect(f.selectVisitorFlow).toHaveBeenCalledOnce();
        expect(f.selectVisitorBundle).toHaveBeenCalledTimes(binding === "s" ? 0 : 1);
        expect(f.putContext).toHaveBeenCalledOnce();
        expect(f.putContext.mock.calls[0][0]).toMatchObject({ campaignIds: ["1"] });
        expect(entry.headers.getSetCookie().some((cookie) => cookie.startsWith("__Host-cvb="))).toBe(true);
        expect(f.writeClick).toHaveBeenCalledOnce();
        // #perf d7 口径统一：v2 交付路径也是真实用户响应，d7 必须与 Server-Timing 同源
        // （同一 workerMsV2 取值）。缺了这条断言，v2 的两次独立 performance.now() 读回会静默漂移。
        const workerDur = Number(/worker;dur=([\d.]+)/.exec(entry.headers.get("server-timing") || "")?.[1]);
        expect(Number.isFinite(workerDur)).toBe(true);
        expect(f.writeClick.mock.calls[0][0].doubles[6]).toBe(Math.round(workerDur));
      });

      it.each([
        {
          name: "privacy",
          sql: `UPDATE app_settings SET value='{"allowCollectingData":false}' WHERE key='privacy'`,
          clicks: 0,
          contexts: 0,
        },
        {
          name: "Flow collection",
          sql: "UPDATE flows SET collect_clicks=0 WHERE id=2",
          clicks: 0,
          contexts: 0,
        },
        {
          name: "tracking cookies",
          sql: `INSERT INTO app_settings(key,value) VALUES('main','{"trackingCookies":false}')`,
          clicks: 1,
          contexts: 1,
        },
      ])(
        `${mode} ${binding} weighted affinity and raw context honor $name disabled after confirmed initial privacy snapshot`,
        async ({ name, sql, clicks, contexts }) => {
          const f = await setup(mode, "after_click", "redirect", true, false, binding);
          // The mocked first live snapshot authorizes collection; primary state now revokes one control.
          f.DB.exec(sql);
          const entry = await f.app.request(`${runtimeOrigin}/c/1`, {}, f.env);
          expect(entry.status).toBe(200);
          expect(f.isUnique).toHaveBeenCalledTimes(name === "privacy" ? 0 : 1);
          expect({
            clickWrites: f.writeClick.mock.calls.length,
            visitorFlowWrites: f.selectVisitorFlow.mock.calls.length,
            visitorBundleWrites: f.selectVisitorBundle.mock.calls.length,
            rawContextWrites: f.putContext.mock.calls.length,
            cookies: entry.headers.getSetCookie(),
          }).toEqual({
            clickWrites: clicks,
            visitorFlowWrites: 0,
            visitorBundleWrites: 0,
            rawContextWrites: contexts,
            cookies: [],
          });
        },
      );
    }

  for (const mode of ["paired", "independent"] as const)
    for (const stage of ["before_click", "after_click"] as const)
      it.each(["local", "redirect"] as const)(
        `${mode} ${stage} %s traverses once from readable entry through CTA`,
        async (kind) => {
          const f = await setup(mode, stage, kind);
          const putAttribution = vi.fn().mockResolvedValue("captured");
          f.env.CLICK_CONTEXT_DO = {
            idFromName: () => "attribution",
            get: () => ({ putAttribution }),
          } as unknown as Env["CLICK_CONTEXT_DO"];
          const entry = await f.app.request(
            `${runtimeOrigin}/c/1?keyword=entry-word`,
            { headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "203.0.113.10" } },
            f.env,
          );
          expect(entry.status).toBe(200);
          let token: string;
          if (kind === "local") token = new URL(((await entry.json()) as { url: string }).url).pathname.slice(5);
          else {
            const html = await entry.text();
            token = html.match(/\/lp-redirect\/(cte2\.[A-Za-z0-9_.-]+)/)![1];
            const second = await f.app.request(`${runtimeOrigin}/lp-redirect/${token}`, {}, f.env);
            expect(second.status).toBe(200);
            expect(await second.text()).toContain("https://landing.example/page?");
          }
          const payload = await (kind === "local" ? verifyCtaDeliveryToken : decryptExternalCtaToken)(
            token,
            runtimeSecret,
            "",
            { audience: runtimeOrigin },
          );
          expect(payload).toMatchObject({
            mode,
            stage,
            campaignId: "1",
            landingId: "3",
            macros: { cost: "1.25", keyword: "entry-word" },
          });
          const target = await f.app.request(`${runtimeOrigin}/cta/${token}`, {}, f.env);
          expect(target.status).toBe(302);
          const offer = new URL(target.headers.get("location")!);
          expect(decodeOutboundSubIdToUuid(offer.searchParams.get("subid")!)).toBe(payload!.rootClickId);
          // 出站短引用落归因；终极 Offer/Landing 由归因记录证明，而不是入口 AE（After Click 入口时尚无 Offer）。
          expect(putAttribution).toHaveBeenCalledOnce();
          expect(putAttribution.mock.calls[0][0]).toMatchObject({
            clickId: payload!.rootClickId,
            campaignId: "1",
            flowId: "2",
            offerId: "4",
            landingId: "3",
          });
          expect(f.writeClick).toHaveBeenCalledTimes(1);
          const point = f.writeClick.mock.calls[0][0];
          expect(point.blobs[1]).toBe(stage === "before_click" ? "4" : "");
          expect(point.blobs[3]).toBe("3");
          expect(f.isUnique).toHaveBeenCalledTimes(1);
          expect(point.doubles.slice(0, 3)).toEqual([1, 1.25, 0]);
        },
      );

  it("honors the current tracking-cookie switch on the v2 entry", async () => {
    const f = await setup("paired", "after_click", "redirect", false);
    const entry = await f.app.request(`${runtimeOrigin}/c/1`, {}, f.env);
    expect(entry.status).toBe(200);
    expect(entry.headers.getSetCookie()).toEqual([]);
  });

  for (const mode of ["paired", "independent"] as const)
    for (const noLanding of [false, true])
      it.each([
        {
          name: "privacy",
          sql: `UPDATE app_settings SET value='{"allowCollectingData":false}' WHERE key='privacy'`,
          clicks: 0,
        },
        { name: "Flow collection", sql: "UPDATE flows SET collect_clicks=0 WHERE id=2", clicks: 0 },
        {
          name: "tracking cookies",
          sql: `INSERT INTO app_settings(key,value) VALUES('main','{"trackingCookies":false}')`,
          clicks: 1,
        },
      ])(
        `${mode} ${noLanding ? "Offer-only" : "Landing"} honors $name disabled after the first live snapshot`,
        async ({ sql, clicks }) => {
          const f = await setup(mode, "after_click", "redirect", true, noLanding);
          // The route retains its earlier allowed snapshot; the delivery primary read observes this change.
          f.DB.exec(sql);
          const entry = await f.app.request(`${runtimeOrigin}/c/1`, {}, f.env);
          expect(entry.status).toBe(noLanding ? 302 : 200);
          expect(f.writeClick).toHaveBeenCalledTimes(clicks);
          expect(entry.headers.getSetCookie()).toEqual([]);
        },
      );

  it("v2 path never calls first-primary on DB.withSession", async () => {
    const f = await setup("paired", "before_click", "local", true, false);
    const withSessionSpy = vi.fn((constraint: string) => ({
      prepare: f.DB.prepare.bind(f.DB),
      batch: f.DB.batch.bind(f.DB),
      constraint,
    }));
    (f.DB as unknown as { withSession?: unknown }).withSession = withSessionSpy;
    const entry = await f.app.request(`${runtimeOrigin}/c/1`, {}, f.env);
    expect(entry.status).toBe(200);
    const primaryCalls = withSessionSpy.mock.calls.filter(([constraint]) => constraint === "first-primary");
    expect(primaryCalls).toHaveLength(0);
  });
});
