import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decryptExternalCtaToken,
  encryptExternalCtaToken,
  verifyCtaDeliveryToken,
  type CtaDeliveryTokenPayload,
} from "./cta-token";
import { decodeOutboundSubIdToUuid } from "./crockford-base32";
import { verifyLandingGateToken, verifyLandingSessionCookie } from "./landing-hmac-gate";
import * as capacity from "./offer-capacity";
import {
  saveFlowDeliveryVersion,
  saveLandingDeliveryVersion,
  type FlowDeliveryVersionInput,
  type LandingDeliveryVersionInput,
} from "./runtime-delivery-versions";
import {
  independentFixture,
  runtimeClick,
  runtimeDimensions,
  runtimeHtml,
  runtimeNow,
  runtimeOrigin,
  runtimeRevision,
  runtimeSecret,
} from "./testing/independent-runtime-fixture";

const rewrite = vi.hoisted(() =>
  vi.fn(
    (html: string, url: string, offer: unknown) =>
      new Response(JSON.stringify({ html, url, offer }), {
        headers: {
          "Content-Type": "text/html",
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
        },
      }),
  ),
);
vi.mock("./landing-cta", () => ({ rewriteLandingCta: rewrite }));

// Resolve after fixture construction: RED must identify the missing executor,
// while real SQLite versions/targets are prepared rather than mocked as valid.
const runtime = () => import("./landing-delivery-runtime");
type BaseFixture = Awaited<ReturnType<typeof independentFixture>>;
const openFixtures: BaseFixture[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  rewrite.mockClear();
  for (const fixture of openFixtures.splice(0)) fixture.DB.close();
});

type Mode = "paired" | "independent";
type Stage = "before_click" | "after_click";
type RedirectType = "302" | "meta" | "js" | "double_meta" | "without_referrer";
type FixtureOptions = {
  mode?: Mode;
  stage?: Stage;
  kind?: "local" | "redirect";
  redirectType?: RedirectType;
  noLanding?: boolean;
};
async function fixture(options: FixtureOptions = {}) {
  const {
    mode = "independent",
    stage = "before_click",
    kind = "redirect",
    redirectType = "302",
    noLanding = false,
  } = options;
  const base = await independentFixture(stage, noLanding);
  openFixtures.push(base);
  await base.DB.prepare("UPDATE flows SET landing_offer_mode=?,offer_selection=? WHERE id=2").bind(mode, stage).run();
  await base.DB.prepare("UPDATE landings SET type=?,url=?,redirect_type=? WHERE id=3")
    .bind(kind, kind === "redirect" ? "https://landing.example/path?kw={keyword}&keep=1#continue" : null, redirectType)
    .run();
  const delivery: LandingDeliveryVersionInput["delivery"] =
    kind === "local"
      ? { kind: "local", html: runtimeHtml, cta: { kind: "anchor_href", placeholder: "{offer}" } }
      : {
          kind: "redirect",
          url: "https://landing.example/path?kw={keyword}&keep=1#continue",
          redirectType,
          cta: { kind: "external_query", parameter: "_cta" },
        };
  const landing = await saveLandingDeliveryVersion(base.DB, { v: 2, landingId: "3", delivery });
  const identity = {
    v: 2 as const,
    mode,
    campaignId: "1",
    flowId: "2",
    schemaRevision: runtimeRevision,
    offerSelection: stage,
  };
  const version = await saveFlowDeliveryVersion(
    base.DB,
    mode === "independent"
      ? {
          ...identity,
          mode,
          landingPool: noLanding
            ? []
            : [{ landingId: "3", landingVersionId: landing.landingVersionId, weight: 100, position: 0 }],
          offerPool: [{ offerId: "4", weight: 100, position: 0 }],
        }
      : {
          ...identity,
          mode,
          pairs: [
            {
              rowId: "pair:0",
              landingId: noLanding ? "" : "3",
              landingVersionId: noLanding ? null : landing.landingVersionId,
              offerId: "4",
              weight: 100,
              position: 0,
            },
          ],
        },
  );
  const putAttribution = vi.fn().mockResolvedValue("captured");
  base.env.CLICK_CONTEXT_DO = {
    idFromName: (name: string) => name,
    get: () => ({ putAttribution }),
  } as unknown as DurableObjectNamespace;
  return { ...base, landing, version, putAttribution };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const context = {
  audience: runtimeOrigin,
  dimensions: runtimeDimensions,
  captureGeneration: "business:delivery-v2",
  nowMs: runtimeNow,
};
function input(f: Fixture) {
  return {
    ...context,
    version: f.version,
    root: { ...f.root, sourceId: "6" },
    macros: { source: "6", keyword: "café & + test", cost: "1.25", sub_id_1: "root-1" },
    privacy: true,
    collectClicks: true,
  };
}
async function enter(f: Fixture, extra: Record<string, unknown> = {}) {
  return (await runtime()).prepareDeliveryEntry(f.env, { ...input(f), ...extra });
}
async function capability(f: Fixture, result: Awaited<ReturnType<typeof enter>>) {
  if (!result.ok) throw new Error(`Entry unavailable: ${result.reason}`);
  let token: string;
  if (f.landing.delivery.kind === "local") {
    token = new URL(JSON.parse(await result.response.clone().text()).url).pathname.slice("/cta/".length);
    expect(token).toMatch(/^cta2\./);
    const payload = await verifyCtaDeliveryToken(token, runtimeSecret, "", {
      audience: runtimeOrigin,
      now: Math.floor(runtimeNow / 1000),
    });
    expect(payload).not.toBeNull();
    return { token, payload: payload!, transport: "internal" as const };
  }
  const url = result.url;
  expect(url).toBeTruthy();
  token = new URL(url!).searchParams.get("_cta")!;
  expect(token).toMatch(/^cte2\./);
  const payload = await decryptExternalCtaToken(token, runtimeSecret, "", {
    audience: runtimeOrigin,
    now: Math.floor(runtimeNow / 1000),
  });
  expect(payload).not.toBeNull();
  return { token, payload: payload!, transport: "external" as const };
}
async function continueFrom(
  f: Fixture,
  payload: CtaDeliveryTokenPayload,
  transport: "internal" | "external" = "external",
  extra: Record<string, unknown> = {},
) {
  return (await runtime()).prepareDeliveryContinuation(f.env, { ...context, capability: payload, transport, ...extra });
}
function noEntryAccounting(f: Fixture) {
  expect(f.writeClick).not.toHaveBeenCalled();
  expect(f.unique).not.toHaveBeenCalled();
}
async function pairedVersion(f: Fixture, pairs: Extract<FlowDeliveryVersionInput, { mode: "paired" }>["pairs"]) {
  return {
    ...f,
    version: await saveFlowDeliveryVersion(f.DB, {
      v: 2,
      mode: "paired",
      campaignId: "1",
      flowId: "2",
      schemaRevision: runtimeRevision,
      offerSelection: f.version.offerSelection,
      pairs,
    }),
  };
}
async function tiedPairedFixture(stage: Stage) {
  const base = await fixture({ mode: "paired", stage });
  await base.DB.batch(
    Array.from({ length: 12 }, (_, index) =>
      base.DB.prepare("INSERT INTO offers(id,name,url) VALUES(?,?,?)").bind(
        100 + index,
        `Tied Offer ${index}`,
        `https://offer-${100 + index}.example/`,
      ),
    ),
  );
  const pairs = Array.from({ length: 12 }, (_, index) => ({
    rowId: `row:${index}`,
    landingId: "3",
    landingVersionId: base.landing.landingVersionId,
    offerId: String(100 + index),
    weight: 1,
    position: 0,
  }));
  return { ...(await pairedVersion(base, pairs)), pairs };
}

describe("immutable v2 Landing delivery executor", () => {
  for (const mode of ["paired", "independent"] as const) {
    for (const stage of ["before_click", "after_click"] as const) {
      it.each(["local", "redirect"] as const)(
        `${mode} ${stage} executes %s entry and CTA with one root click`,
        async (kind) => {
          const f = await fixture({ mode, stage, kind });
          const result = await enter(f);
          expect(result).toMatchObject({
            ok: true,
            landingId: "3",
            selectedOfferId: stage === "before_click" ? "4" : "",
            actualOfferId: stage === "before_click" ? "4" : "",
            selectionStage: stage === "before_click" ? "before" : "after",
          });
          if (!result.ok) return;
          expect(result.response.headers.get("cache-control")).toContain("no-store");
          expect(result.response.headers.get("referrer-policy")).toBe("no-referrer");
          const { payload, transport } = await capability(f, result);
          expect(payload).toMatchObject({
            v: 2,
            mode,
            stage,
            rootClickId: runtimeClick,
            sourceId: "6",
            schemaRevision: runtimeRevision,
            flowVersionId: f.version.flowVersionId,
            landingVersionId: f.landing.landingVersionId,
            macros: input(f).macros,
          });
          if (stage === "after_click") expect(payload).not.toHaveProperty("chosenOfferId");
          else expect(payload.chosenOfferId).toBe("4");
          const onward = await continueFrom(f, payload, transport);
          expect(onward).toMatchObject({ ok: true, landingId: "3", selectedOfferId: "4", actualOfferId: "4" });
          if (!onward.ok) return;
          expect(onward.response.headers.get("referrer-policy")).toBe("no-referrer");
          const url = new URL(onward.url!);
          expect(url.origin).toBe("https://offer.example");
          expect(decodeOutboundSubIdToUuid(url.searchParams.get("subid")!)).toBe(runtimeClick);
          expect(f.putAttribution).toHaveBeenCalledOnce();
          expect(f.putAttribution.mock.calls[0][0]).toMatchObject({
            clickId: runtimeClick,
            campaignId: "1",
            flowId: "2",
            landingId: "3",
            offerId: "4",
            sourceId: "6",
          });
          expect(f.writeProgression).toHaveBeenCalledTimes(2);
          expect(f.writeProgression.mock.calls[0][0].blobs).toContain("landing_view");
          expect(f.writeProgression.mock.calls[1][0].blobs).toContain("offer_visit");
          noEntryAccounting(f);
        },
      );
    }
  }

  it.each(["302", "meta", "js", "double_meta", "without_referrer"] as const)(
    "delivers Redirect subtype %s with opaque preserved query context",
    async (redirectType) => {
      const f = await fixture({ redirectType, stage: "after_click" });
      const result = await enter(f);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const url = new URL(result.url!);
      expect(url.origin).toBe("https://landing.example");
      expect(url.searchParams.get("kw")).toBe("café & + test");
      expect(url.searchParams.get("keep")).toBe("1");
      expect(url.hash).toBe("#continue");
      const { token } = await capability(f, result);
      if (redirectType === "302") {
        expect(result.response.status).toBe(302);
        expect(result.response.headers.get("location")).toBe(result.url);
      } else {
        const html = await result.response.text();
        expect(html).toContain(
          redirectType === "double_meta" ? `${runtimeOrigin}/lp-redirect/${token}` : "landing.example",
        );
        expect(html).toContain(redirectType === "js" ? "window.location.replace" : 'http-equiv="refresh"');
      }
      expect(rewrite).not.toHaveBeenCalled();
      noEntryAccounting(f);
    },
  );

  it.each(["paired", "independent"] as const)(
    "%s After postpones capacity and Offer choice until CTA",
    async (mode) => {
      const f = await fixture({ mode, stage: "after_click" });
      await f.DB.prepare("UPDATE offers SET conversion_cap_enabled=1,total_cap=0 WHERE id=4").run();
      const resolve = vi.spyOn(capacity, "resolveCapacityOffer");
      const result = await enter(f);
      expect(result).toMatchObject({ ok: true, actualOfferId: "", selectedOfferId: "" });
      expect(resolve).not.toHaveBeenCalled();
      const { payload } = await capability(f, result);
      expect((await continueFrom(f, payload)).ok).toBe(false);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(f.writeProgression).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["paired", "independent"] as const)(
    "%s Offer-only After delivers immediately without a CTA",
    async (mode) => {
      const f = await fixture({ mode, noLanding: true, stage: "after_click" });
      const result = await enter(f);
      expect(result).toMatchObject({ ok: true, landingId: "", actualOfferId: "4", selectedOfferId: "4" });
      if (result.ok) {
        expect(result.response.headers.get("referrer-policy")).toBe("no-referrer");
        expect(new URL(result.url!).searchParams.has("_cta")).toBe(false);
      }
      expect(rewrite).not.toHaveBeenCalled();
      expect(f.writeProgression).toHaveBeenCalledTimes(1);
      expect(f.writeProgression.mock.calls[0][0].blobs).toContain("offer_visit");
      noEntryAccounting(f);
    },
  );

  it("preserves repeated original paired rows and forbids a cross-Landing Cartesian choice", async () => {
    const base = await fixture({ mode: "paired", stage: "after_click" });
    await base.DB.prepare(
      "INSERT INTO landings(id,name,type,url) VALUES(7,'Other','redirect','https://other-landing.example/')",
    ).run();
    const other = await saveLandingDeliveryVersion(base.DB, {
      v: 2,
      landingId: "7",
      delivery: {
        kind: "redirect",
        url: "https://other-landing.example/",
        redirectType: "302",
        cta: { kind: "external_query", parameter: "_cta" },
      },
    });
    const pairs = [
      {
        rowId: "pair:0",
        landingId: "3",
        landingVersionId: base.landing.landingVersionId,
        offerId: "4",
        weight: 70,
        position: 0,
      },
      {
        rowId: "pair:1",
        landingId: "3",
        landingVersionId: base.landing.landingVersionId,
        offerId: "4",
        weight: 30,
        position: 1,
      },
      {
        rowId: "pair:2",
        landingId: "7",
        landingVersionId: other.landingVersionId,
        offerId: "5",
        weight: 100,
        position: 2,
      },
    ];
    const f = await pairedVersion(base, pairs);
    const binding = vi.fn(async (_choice: unknown) => ({ landingId: "3", offerId: "" }));
    const result = await enter(f, { binding });
    expect(result).toMatchObject({ ok: true, landingId: "3", selectedOfferId: "" });
    expect(binding.mock.calls[0]?.[0]).toMatchObject({
      stage: "entry",
      selectionStage: "after",
      pairedRows: pairs.map(({ landingId, offerId, weight }) => ({ landingId, offerId, weight })),
      rowSeed: expect.any(Number),
    });
    const { payload } = await capability(f, result);
    const invalidBinding = vi.fn(async (_choice: unknown) => ({ landingId: "3", offerId: "5" }));
    expect((await continueFrom(f, payload, "external", { binding: invalidBinding })).ok).toBe(false);
    expect(invalidBinding.mock.calls[0]?.[0]).toMatchObject({
      eligibleLandingIds: ["3"],
      eligibleOfferIds: ["4"],
      pairedRows: pairs.slice(0, 2).map(({ landingId, offerId, weight }) => ({ landingId, offerId, weight })),
    });
    const onward = await continueFrom(f, payload);
    expect(onward).toMatchObject({ ok: true, selectedOfferId: "4" });
  });

  it("paired Before binds the original tuple and CTA may not override its signed Offer", async () => {
    const base = await fixture({ mode: "paired" });
    const f = await pairedVersion(base, [
      {
        rowId: "a",
        landingId: "3",
        landingVersionId: base.landing.landingVersionId,
        offerId: "4",
        weight: 50,
        position: 0,
      },
      {
        rowId: "b",
        landingId: "3",
        landingVersionId: base.landing.landingVersionId,
        offerId: "5",
        weight: 50,
        position: 1,
      },
    ]);
    const result = await enter(f, { binding: async () => ({ landingId: "3", offerId: "4" }) });
    const { payload } = await capability(f, result);
    const binding = vi.fn(async (_choice: unknown) => ({ landingId: "3", offerId: "5" }));
    expect((await continueFrom(f, payload, "external", { binding })).ok).toBe(false);
    expect(binding.mock.calls[0]?.[0]).toMatchObject({ eligibleOfferIds: ["4"], proposedOfferId: "4" });
  });

  it("preserves all 12 original same-position paired rows at entry rather than sorting row IDs lexically", async () => {
    const f = await tiedPairedFixture("before_click");
    const binding = vi.fn(async (choice: { proposedLandingId: string; proposedOfferId: string }) => ({
      landingId: choice.proposedLandingId,
      offerId: choice.proposedOfferId,
    }));
    const result = await enter(f, { binding });
    // The fixed root's pair seed falls into original row 2, not lexically reordered row 10.
    expect(result).toMatchObject({ ok: true, selectedOfferId: "102", actualOfferId: "102" });
    expect(binding.mock.calls[0]?.[0]).toMatchObject({
      pairedRows: f.pairs.map(({ landingId, offerId, weight }) => ({ landingId, offerId, weight })),
    });
  });

  it("preserves all 12 original same-position paired rows when choosing the After CTA Offer", async () => {
    const f = await tiedPairedFixture("after_click");
    const { payload } = await capability(f, await enter(f));
    const binding = vi.fn(async (choice: { proposedLandingId: string; proposedOfferId: string }) => ({
      landingId: choice.proposedLandingId,
      offerId: choice.proposedOfferId,
    }));
    const result = await continueFrom(f, payload, "external", { binding });
    // The fixed root's Offer seed falls into original row 8, not lexically reordered row 6.
    expect(result).toMatchObject({ ok: true, selectedOfferId: "108", actualOfferId: "108" });
    expect(binding.mock.calls[0]?.[0]).toMatchObject({
      pairedRows: f.pairs.map(({ landingId, offerId, weight }) => ({ landingId, offerId, weight })),
    });
  });

  it("paired After accepts its no-Landing group without mixing another group's Offer", async () => {
    const base = await fixture({ mode: "paired", stage: "after_click" });
    const f = await pairedVersion(base, [
      {
        rowId: "a",
        landingId: "3",
        landingVersionId: base.landing.landingVersionId,
        offerId: "4",
        weight: 50,
        position: 0,
      },
      { rowId: "b", landingId: "", landingVersionId: null, offerId: "5", weight: 50, position: 1 },
    ]);
    expect(await enter(f, { binding: async () => ({ landingId: "", offerId: "5" }) })).toMatchObject({
      ok: true,
      landingId: "",
      selectedOfferId: "5",
      actualOfferId: "5",
    });
    expect((await enter(f, { binding: async () => ({ landingId: "", offerId: "4" }) })).ok).toBe(false);
  });

  it.each(["before_click", "after_click"] as const)(
    "%s CTA rechecks capacity and uses actual Offer Network and Campaign parameters",
    async (stage) => {
      const f = await fixture({ mode: "paired", stage });
      await f.DB.prepare("INSERT INTO networks(id,name,offer_parameters) VALUES(1,'Actual network',?)")
        .bind(
          JSON.stringify([
            { name: "tid", value: "{click_id}" },
            { name: "oid", value: "{offer_id}" },
            { name: "kw", value: "{keyword}" },
          ]),
        )
        .run();
      await f.DB.prepare("UPDATE campaigns SET parameters=? WHERE id=1")
        .bind(JSON.stringify([{ name: "campaign_kw", value: "{keyword}" }]))
        .run();
      const result = await enter(f);
      const { payload } = await capability(f, result);
      await f.DB.prepare(
        "UPDATE offers SET conversion_cap_enabled=1,total_cap=0,alternative_offer_id='5' WHERE id=4",
      ).run();
      await f.DB.prepare("UPDATE offers SET network_id=1 WHERE id=5").run();
      const onward = await continueFrom(f, payload);
      expect(onward).toMatchObject({ ok: true, selectedOfferId: "4", actualOfferId: "5" });
      if (!onward.ok) return;
      const url = new URL(onward.url!);
      expect(url.origin).toBe("https://alternative.example");
      expect(url.searchParams.get("oid")).toBe("5");
      expect(url.searchParams.get("kw")).toBe("café & + test");
      expect(url.searchParams.get("campaign_kw")).toBe("café & + test");
      expect(url.searchParams.get("tid")).toBe(url.searchParams.get("subid"));
      expect(decodeOutboundSubIdToUuid(url.searchParams.get("subid")!)).toBe(runtimeClick);
      expect(f.putAttribution).toHaveBeenCalledOnce();
      expect(f.putAttribution.mock.calls[0][0]).toMatchObject({
        clickId: runtimeClick,
        sourceId: "6",
        offerId: "5",
        landingId: "3",
        campaignId: "1",
      });
      noEntryAccounting(f);
    },
  );

  it("serves immutable Landing content and allows an old CTA revision after compatible edits", async () => {
    const f = await fixture({ kind: "local", stage: "after_click" });
    const result = await enter(f);
    const { payload } = await capability(f, result);
    await f.DB.prepare("UPDATE flows SET schema_revision='newer-revision' WHERE id=2").run();
    await f.DB.prepare("UPDATE landings SET html='<p>mutable new HTML</p>' WHERE id=3").run();
    expect((await continueFrom(f, payload, "internal")).ok).toBe(true);
    expect((await enter(f)).ok).toBe(true);
    expect(rewrite).toHaveBeenLastCalledWith(runtimeHtml, expect.any(String), null);
  });

  it.each([
    "UPDATE flows SET state='paused' WHERE id=2",
    "UPDATE flows SET archived_at='2026-11-14' WHERE id=2",
    "UPDATE campaigns SET state='inactive' WHERE id=1",
    "UPDATE campaigns SET archived_at='2026-11-14' WHERE id=1",
    "UPDATE flows SET landing_offer_mode='paired' WHERE id=2",
    "UPDATE flows SET direct_url='https://direct.example/' WHERE id=2",
    "UPDATE flows SET action_type='do_nothing' WHERE id=2",
    "UPDATE landings SET state='paused' WHERE id=3",
    "UPDATE landings SET archived_at='2026-11-14' WHERE id=3",
    "UPDATE landings SET type='local' WHERE id=3",
  ])("rechecks current authority on entry and continuation: %s", async (sql) => {
    const f = await fixture();
    const { payload } = await capability(f, await enter(f));
    await f.DB.prepare(sql).run();
    expect((await enter(f)).ok).toBe(false);
    expect((await continueFrom(f, payload)).ok).toBe(false);
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
  });

  it.each(["internal", "external"] as const)(
    "rejects the wrong %s transport for the immutable Landing kind",
    async (transport) => {
      const f = await fixture({ kind: transport === "internal" ? "redirect" : "local" });
      const { payload } = await capability(f, await enter(f));
      expect((await continueFrom(f, payload, transport)).ok).toBe(false);
    },
  );

  it.each([
    { mode: "paired" },
    { campaignId: "9" },
    { flowId: "9" },
    { flowVersionId: "f".repeat(64) },
    { landingId: "9" },
    { landingVersionId: "f".repeat(64) },
    { schemaRevision: "wrong" },
    { stage: "after_click" },
    { chosenOfferId: "5" },
    { aud: "https://other.example" },
    { expiresAt: Math.floor(runtimeNow / 1000) },
    { issuedAt: Math.floor(runtimeNow / 1000) + 301 },
  ])("rejects mismatched immutable identity or expired capability %j", async (change) => {
    const f = await fixture();
    const { payload } = await capability(f, await enter(f));
    expect((await continueFrom(f, { ...payload, ...change } as CtaDeliveryTokenPayload)).ok).toBe(false);
  });

  it.each([
    ["privacy", { allowCollectingData: false }],
    ["privacy", "not-json"],
    ["main", { trackingCookies: false }],
  ] as const)("checks current %s setting before binding or observing", async (key, value) => {
    const f = await fixture({ stage: "after_click" });
    const { payload } = await capability(f, await enter(f));
    await f.DB.prepare(
      "INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    )
      .bind(key, typeof value === "string" ? value : JSON.stringify(value))
      .run();
    const binding = vi.fn(async () => ({ landingId: "3", offerId: "4" }));
    const onward = await continueFrom(f, payload, "external", { binding });
    expect(onward.ok).toBe(true);
    expect(binding).not.toHaveBeenCalled();
    expect(f.writeProgression).toHaveBeenCalledTimes(key === "main" ? 2 : 1);
  });

  it("current collection disable suppresses binding and observations at entry and CTA", async () => {
    const f = await fixture({ stage: "after_click" });
    const { payload } = await capability(f, await enter(f));
    await f.DB.prepare("UPDATE flows SET collect_clicks=0 WHERE id=2").run();
    const binding = vi.fn(async () => ({ landingId: "3", offerId: "4" }));
    expect((await enter(f, { binding })).ok).toBe(true);
    expect((await continueFrom(f, payload, "external", { binding })).ok).toBe(true);
    expect(binding).not.toHaveBeenCalled();
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
    noEntryAccounting(f);
  });

  it.each(["privacy", "collectClicks"] as const)(
    "signs the effective current %s opt-out so a later global enable cannot revive it",
    async (flag) => {
      const f = await fixture({ stage: "after_click" });
      if (flag === "privacy")
        await f.DB.prepare(
          "INSERT INTO app_settings(key,value) VALUES('privacy',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        )
          .bind(JSON.stringify({ allowCollectingData: false }))
          .run();
      else await f.DB.prepare("UPDATE flows SET collect_clicks=0 WHERE id=2").run();
      const { payload } = await capability(f, await enter(f));
      expect(payload[flag]).toBe(false);
      if (flag === "privacy")
        await f.DB.prepare("UPDATE app_settings SET value=? WHERE key='privacy'")
          .bind(JSON.stringify({ allowCollectingData: true }))
          .run();
      else await f.DB.prepare("UPDATE flows SET collect_clicks=1 WHERE id=2").run();
      expect((await continueFrom(f, payload)).ok).toBe(true);
      expect(f.writeProgression).not.toHaveBeenCalled();
    },
  );

  it.each(["privacy", "collectClicks"] as const)("retains the signed %s opt-out at continuation", async (flag) => {
    const f = await fixture({ stage: "after_click" });
    const result = await enter(f, { [flag]: false });
    const { payload } = await capability(f, result);
    const binding = vi.fn(async () => ({ landingId: "3", offerId: "4" }));
    expect((await continueFrom(f, payload, "external", { binding })).ok).toBe(true);
    expect(binding).not.toHaveBeenCalled();
    expect(f.writeProgression).not.toHaveBeenCalled();
  });

  it("distinguishes primary D1 outages and never silently retries a failed binding", async () => {
    const f = await fixture();
    const { payload } = await capability(f, await enter(f));
    const binding = vi.fn(async () => {
      throw new Error("DO unavailable");
    });
    expect((await continueFrom(f, payload, "external", { binding })).ok).toBe(false);
    expect(binding).toHaveBeenCalledTimes(1);
    vi.spyOn(f.DB, "prepare").mockImplementation(() => {
      throw new Error("private SQL outage");
    });
    expect(await enter(f)).toEqual({ ok: false, reason: "storage_unavailable" });
    expect(await continueFrom(f, payload)).toEqual({ ok: false, reason: "storage_unavailable" });
  });

  it("does not trust caller-mutated version pools or mismatched root identity", async () => {
    const f = await fixture({ stage: "after_click" });
    expect((await enter(f, { root: { ...f.root, campaignId: "9" } })).ok).toBe(false);
    expect((await enter(f, { root: { ...f.root, flowId: "9" } })).ok).toBe(false);
    expect(
      await enter(f, { version: { ...f.version, offerPool: [{ offerId: "5", weight: 100, position: 0 }] } }),
    ).toMatchObject({ ok: true });
  });

  it("does not turn progression storage failures into repeated navigation", async () => {
    const f = await fixture();
    f.writeProgression.mockImplementation(() => {
      throw new Error("AE unavailable");
    });
    expect((await enter(f)).ok).toBe(true);
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
    noEntryAccounting(f);
  });

  it("double-meta bridge preserves exactly the original external capability and has no execution side effects", async () => {
    const f = await fixture({ redirectType: "double_meta", stage: "after_click", mode: "paired" });
    const result = await enter(f);
    const { payload, token } = await capability(f, result);
    const resolve = vi.spyOn(capacity, "resolveCapacityOffer");
    const bridged = await (
      await runtime()
    ).prepareLandingBridge(f.env, {
      audience: runtimeOrigin,
      capability: payload,
      externalToken: token,
      nowMs: runtimeNow,
    });
    expect(bridged.ok).toBe(true);
    if (!bridged.ok) return;
    expect(bridged.response.headers.get("cache-control")).toContain("no-store");
    expect(bridged.response.headers.get("referrer-policy")).toBe("no-referrer");
    const body = await bridged.response.text();
    expect(body).toContain("landing.example");
    expect(body).toContain(token);
    expect(body).not.toContain("/lp-redirect/");
    expect(resolve).not.toHaveBeenCalled();
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
    noEntryAccounting(f);
  });

  it.each(["302", "local"] as const)(
    "bridge rejects %s delivery even with an authenticated v2 capability",
    async (kind) => {
      const f = await fixture({ kind: kind === "local" ? "local" : "redirect" });
      const { payload } = await capability(f, await enter(f));
      const externalToken = await encryptExternalCtaToken(payload, runtimeSecret);
      expect(
        (
          await (
            await runtime()
          ).prepareLandingBridge(f.env, {
            audience: runtimeOrigin,
            capability: payload,
            externalToken,
            nowMs: runtimeNow,
          })
        ).ok,
      ).toBe(false);
    },
  );

  it("bridge rechecks current target eligibility without touching unavailable capacity", async () => {
    const f = await fixture({ redirectType: "double_meta" });
    const { payload, token } = await capability(f, await enter(f));
    await f.DB.prepare("UPDATE landings SET state='paused' WHERE id=3").run();
    const resolve = vi.spyOn(capacity, "resolveCapacityOffer").mockRejectedValue(new Error("must not execute"));
    expect(
      (
        await (
          await runtime()
        ).prepareLandingBridge(f.env, {
          audience: runtimeOrigin,
          capability: payload,
          externalToken: token,
          nowMs: runtimeNow,
        })
      ).ok,
    ).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
  });

  it("bridge rejects a different encrypted root and expired or mismatched authority", async () => {
    const f = await fixture({ redirectType: "double_meta" });
    const { payload, token } = await capability(f, await enter(f));
    const mismatched = await encryptExternalCtaToken({ ...payload, rootClickId: crypto.randomUUID() }, runtimeSecret);
    const bridge = (externalToken: string, extra: Record<string, unknown> = {}) =>
      runtime().then((executor) =>
        executor.prepareLandingBridge(f.env, {
          audience: runtimeOrigin,
          capability: payload,
          externalToken,
          nowMs: runtimeNow,
          ...extra,
        }),
      );
    expect((await bridge(mismatched)).ok).toBe(false);
    expect((await bridge(token, { nowMs: payload.expiresAt * 1000 })).ok).toBe(false);
    await f.DB.prepare("UPDATE flows SET direct_url='https://direct.example/' WHERE id=2").run();
    expect((await bridge(token)).ok).toBe(false);
    noEntryAccounting(f);
  });

  it("rejects invalid clocks, malformed macros and unauthorized binding without an observation", async () => {
    const f = await fixture({ kind: "local", stage: "after_click" });
    expect((await enter(f, { nowMs: Number.NaN })).ok).toBe(false);
    expect((await enter(f, { macros: { cost: "Infinity" } })).ok).toBe(false);
    expect((await enter(f, { macros: { keyword: "x".repeat(513) } })).ok).toBe(false);
    expect((await enter(f, { macros: { destination: "https://evil.example/" } })).ok).toBe(false);
    expect((await enter(f, { binding: async () => ({ landingId: "999", offerId: "" }) })).ok).toBe(false);
    const { payload } = await capability(f, await enter(f));
    expect((await continueFrom(f, payload, "internal", { nowMs: Number.POSITIVE_INFINITY })).ok).toBe(false);
    await expect(
      (await runtime()).prepareLandingBridge(f.env, {
        capability: payload,
        audience: runtimeOrigin,
        externalToken: "bad",
        nowMs: Number.NaN,
      }),
    ).resolves.toMatchObject({ ok: false });
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
  });

  it("issues same-origin __lp_sess cookie via buildGateHandoffResponse when gate_enabled=1", async () => {
    const f = await fixture({ kind: "redirect", redirectType: "302" });
    const sameOriginUrl = `${runtimeOrigin}/lp/promo?kw={keyword}`;
    await f.DB.prepare(
      "UPDATE landings SET url=?, gate_enabled=1, gate_mode='hmac_cookie', gate_ttl_seconds=600 WHERE id=3",
    )
      .bind(sameOriginUrl)
      .run();
    const landing = await saveLandingDeliveryVersion(f.DB, {
      v: 2,
      landingId: "3",
      delivery: {
        kind: "redirect",
        url: sameOriginUrl,
        redirectType: "302",
        cta: { kind: "external_query", parameter: "_cta" },
      },
    });
    const version = await saveFlowDeliveryVersion(f.DB, {
      v: 2,
      mode: "independent",
      campaignId: "1",
      flowId: "2",
      schemaRevision: runtimeRevision,
      offerSelection: "before_click",
      landingPool: [{ landingId: "3", landingVersionId: landing.landingVersionId, weight: 100, position: 0 }],
      offerPool: [{ offerId: "4", weight: 100, position: 0 }],
    });

    const result = await enter({ ...f, version, landing });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response.status).toBe(302);
    const setCookie = result.response.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("__lp_sess=");
    const cookiePair = setCookie.split(";")[0];
    const verified = await verifyLandingSessionCookie(
      f.env,
      new Request(`${runtimeOrigin}/lp/promo`, { headers: { Cookie: cookiePair } }),
      "3",
    );
    expect(verified).toEqual({ valid: true, clickId: runtimeClick });
  });

  it("issues cross-origin POST trampoline via buildGateHandoffResponse when gate_enabled=1", async () => {
    const f = await fixture({ kind: "redirect", redirectType: "302" });
    await f.DB.prepare(
      "UPDATE landings SET gate_enabled=1, gate_mode='hmac_cookie', gate_ttl_seconds=300 WHERE id=3",
    ).run();

    const result = await enter(f);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response.status).toBe(200);
    const html = await result.response.text();
    expect(html).toContain('action="https://landing.example/lp-gate/enter"');
    const tokenMatch = html.match(/name="_lp_gate" value="([^"]+)"/);
    expect(tokenMatch?.[1]).toBeTruthy();
    const verified = await verifyLandingGateToken(f.env, tokenMatch![1], "3");
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.payload.clk).toBe(runtimeClick);
      expect(verified.payload.cid).toBe("1");
    }
  });
});
