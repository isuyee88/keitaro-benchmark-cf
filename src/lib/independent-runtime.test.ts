import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { prepareIndependentContinuation, prepareIndependentEntry } from "./independent-runtime";
import { verifyCtaToken } from "./cta-token";
import { createCt3 } from "./ct3";
import { decodeOutboundSubIdToUuid } from "./crockford-base32";
import { saveFlowRuntimeVersion, saveLandingRuntimeVersion } from "./runtime-versions";
import {
  independentFixture,
  independentInput,
  runtimeClick,
  runtimeDimensions,
  runtimeHtml,
  runtimeNow,
  runtimeOrigin,
  runtimeSecret,
} from "./testing/independent-runtime-fixture";

const rewrite = vi.hoisted(() =>
  vi.fn(
    (html: string, url: string) =>
      new Response(JSON.stringify({ html, url }), { headers: { "Content-Type": "text/html" } }),
  ),
);
vi.mock("./landing-cta", () => ({ rewriteLandingCta: rewrite }));
type Fixture = Awaited<ReturnType<typeof independentFixture>>;
let fixture: Fixture | undefined;
afterEach(() => {
  fixture?.DB.close();
  fixture = undefined;
  rewrite.mockClear();
});

async function entry(stage: "before_click" | "after_click" = "before_click", noLanding = false) {
  fixture = await independentFixture(stage, noLanding);
  const result = await prepareIndependentEntry(fixture.env, independentInput(fixture));
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("entry failed");
  return { fixture, result };
}
function recordAttribution(f: Fixture) {
  const putAttribution = vi.fn().mockResolvedValue("captured");
  f.env.CLICK_CONTEXT_DO = {
    idFromName: (name: string) => name,
    get: () => ({ putAttribution }),
  } as unknown as Env["CLICK_CONTEXT_DO"];
  return putAttribution;
}
async function capability(result: Awaited<ReturnType<typeof prepareIndependentEntry>>) {
  if (!result.ok) throw new Error("entry failed");
  const text = await result.response.text();
  const token = new URL(JSON.parse(text).url).pathname.slice("/cta/".length);
  const value = await verifyCtaToken(token, runtimeSecret, "", {
    audience: runtimeOrigin,
    now: Math.floor(runtimeNow / 1000),
  });
  expect(value).not.toBeNull();
  return value!;
}

describe("independent Landing/Offer runtime", () => {
  it("distinguishes entry and continuation storage failures from unavailable targets", async () => {
    const { fixture: f, result } = await entry();
    const token = await capability(result);
    vi.spyOn(f.DB, "prepare").mockImplementation(() => {
      throw new Error("private SQL failure");
    });
    expect(await prepareIndependentEntry(f.env, independentInput(f))).toEqual({
      ok: false,
      reason: "storage_unavailable",
    });
    expect(
      await prepareIndependentContinuation(f.env, {
        capability: token,
        audience: runtimeOrigin,
        captureGeneration: null,
        dimensions: runtimeDimensions,
        nowMs: runtimeNow,
      }),
    ).toEqual({ ok: false, reason: "storage_unavailable" });
  });
  it("passes the actual Before Click Offer metadata into Landing rendering and refreshes it on entry", async () => {
    fixture = await independentFixture();
    await fixture.DB.prepare(
      "UPDATE offers SET conversion_cap_enabled=1,total_cap=0,alternative_offer_id='5',values_json=? WHERE id=4",
    )
      .bind(JSON.stringify([{ name: "brand", value: "wrong" }]))
      .run();
    await fixture.DB.prepare("UPDATE offers SET name='Actual',values_json=? WHERE id=5")
      .bind(JSON.stringify([{ name: "brand", value: "right" }]))
      .run();
    const result = await prepareIndependentEntry(fixture.env, independentInput(fixture));
    expect(result).toMatchObject({ ok: true, selectedOfferId: "4", actualOfferId: "5" });
    expect(rewrite).toHaveBeenLastCalledWith(
      runtimeHtml,
      expect.stringContaining(`${runtimeOrigin}/cta/`),
      expect.objectContaining({ offerName: "Actual", offerValues: { brand: "right" } }),
    );
    await fixture.DB.prepare("UPDATE offers SET name='New name',values_json=NULL WHERE id=5").run();
    await prepareIndependentEntry(fixture.env, independentInput(fixture));
    expect(rewrite).toHaveBeenLastCalledWith(
      runtimeHtml,
      expect.any(String),
      expect.objectContaining({ offerName: "New name", offerValues: {} }),
    );
  });

  it("does not supply invented Offer metadata to an After Click Landing", async () => {
    fixture = await independentFixture("after_click");
    const result = await prepareIndependentEntry(fixture.env, independentInput(fixture));
    expect(result).toMatchObject({ ok: true, selectedOfferId: "", actualOfferId: "" });
    expect(rewrite).toHaveBeenLastCalledWith(runtimeHtml, expect.any(String), null);
  });
  it.each(["before_click", "after_click"] as const)(
    "preserves Campaign attribution and uses the capacity alternative's current Network at %s CTA",
    async (stage) => {
      const { fixture: f, result } = await entry(stage);
      const putAttribution = recordAttribution(f);
      const p = await capability(result);
      await f.DB.prepare("INSERT INTO networks(id,name,offer_parameters) VALUES(1,'Original',?),(2,'Alternative',?)")
        .bind(
          JSON.stringify([{ name: "wrong", value: "original" }]),
          JSON.stringify([
            { name: "tid", value: "{subid:_}" },
            { name: "click_id", value: "{click_id}" },
            { name: "context", value: "{keyword}" },
            { name: "offer", value: "{offer_id}" },
            { name: "campaign_tracking", value: "overwrite" },
          ]),
        )
        .run();
      await f.DB.prepare("UPDATE campaigns SET parameters=? WHERE id=1")
        .bind(JSON.stringify([{ name: "campaign_tracking", value: "{click_id}" }]))
        .run();
      await f.DB.prepare(
        "UPDATE offers SET network_id=1,conversion_cap_enabled=1,total_cap=0,alternative_offer_id='5' WHERE id=4",
      ).run();
      await f.DB.prepare("UPDATE offers SET network_id=2 WHERE id=5").run();
      const onward = await prepareIndependentContinuation(f.env, {
        capability: p,
        audience: runtimeOrigin,
        dimensions: runtimeDimensions,
        captureGeneration: "business:runtime-v1",
        nowMs: runtimeNow,
      });
      expect(onward).toMatchObject({ ok: true, selectedOfferId: "4", actualOfferId: "5" });
      if (!onward.ok) return;
      const url = new URL(onward.response.headers.get("location")!);
      const signed = url.searchParams.get("subid")!;
      expect(decodeOutboundSubIdToUuid(signed)).toBe(runtimeClick);
      expect(putAttribution).toHaveBeenCalledOnce();
      expect(putAttribution.mock.calls[0][0]).toMatchObject({
        clickId: runtimeClick,
        campaignId: "1",
        flowId: "2",
        offerId: "5",
        landingId: "3",
        sourceId: "",
      });
      expect(url.searchParams.get("campaign_tracking")).toBe(signed);
      expect(url.searchParams.get("click_id")).toBe(signed);
      expect(url.searchParams.get("context")).toBe("root-keyword");
      expect(url.searchParams.get("offer")).toBe("5");
      expect(url.searchParams.has("wrong")).toBe(false);
      // 短 subid 不含 ct3 的签名分隔符，`{subid:_}` 折叠为原样引用。
      expect(url.searchParams.get("tid")).toBe(signed);
    },
  );

  it.each(["before_click", "after_click"] as const)(
    "uses the actual Offer's active Network parameters for %s direct delivery",
    async (stage) => {
      fixture = await independentFixture(stage, true);
      await fixture.DB.prepare("INSERT INTO networks(id,name,offer_parameters) VALUES(1,?,?)")
        .bind(
          "Network",
          JSON.stringify([
            { name: "tid", value: "{click_id}" },
            { name: "context", value: "{keyword}" },
          ]),
        )
        .run();
      await fixture.DB.prepare("UPDATE offers SET network_id=1 WHERE id=4").run();
      const result = await prepareIndependentEntry(fixture.env, independentInput(fixture));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const url = new URL(result.response.headers.get("location")!);
      expect(url.searchParams.get("tid")).toBe(url.searchParams.get("subid"));
      expect(url.searchParams.get("context")).toBe("root-keyword");
    },
  );
  it("uses the capacity alternative's Network parameters and drops them after Network archive", async () => {
    fixture = await independentFixture("before_click", true);
    await fixture.DB.prepare("INSERT INTO networks(id,name,offer_parameters) VALUES(1,?,?)")
      .bind(
        "Alternative network",
        JSON.stringify([
          { name: "tid", value: "{click_id}" },
          { name: "offer", value: "{offer_id}" },
        ]),
      )
      .run();
    await fixture.DB.prepare(
      "UPDATE offers SET conversion_cap_enabled=1,total_cap=0,alternative_offer_id='5' WHERE id=4",
    ).run();
    await fixture.DB.prepare("UPDATE offers SET network_id=1 WHERE id=5").run();
    const first = await prepareIndependentEntry(fixture.env, independentInput(fixture));
    expect(first).toMatchObject({ ok: true, actualOfferId: "5" });
    if (!first.ok) return;
    const url = new URL(first.response.headers.get("location")!);
    expect(url.searchParams.get("tid")).toBe(url.searchParams.get("subid"));
    expect(url.searchParams.get("offer")).toBe("5");
    await fixture.DB.prepare("UPDATE networks SET archived_at='2026-11-13' WHERE id=1").run();
    const second = await prepareIndependentEntry(fixture.env, independentInput(fixture));
    expect(second.ok).toBe(true);
    if (second.ok) expect(new URL(second.response.headers.get("location")!).searchParams.has("tid")).toBe(false);
  });
  it("selects Before at entry, preserves original Landing HTML and signs snapshot/root references", async () => {
    const { fixture: f, result } = await entry();
    expect(result).toMatchObject({
      landingId: "3",
      selectedOfferId: "4",
      actualOfferId: "4",
      selectionStage: "before",
    });
    expect(rewrite).toHaveBeenCalledWith(
      runtimeHtml,
      expect.stringContaining(`${runtimeOrigin}/cta/`),
      expect.objectContaining({ offerName: "Offer", offerValues: {} }),
    );
    const p = await capability(result);
    expect(p).toMatchObject({
      stage: "before_click",
      chosenOfferId: "4",
      flowVersionId: f.version.flowVersionId,
      landingVersionId: f.landing.contentHash,
      rootClickId: runtimeClick,
      sourceId: "",
      macros: { cost: "1.25", keyword: "root-keyword" },
    });
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
    expect(f.writeProgression.mock.calls[0][0].blobs).toEqual(expect.arrayContaining(["landing_view", "before", "3"]));
    expect(f.writeClick).not.toHaveBeenCalled();
    expect(f.unique).not.toHaveBeenCalled();
  });
  it("After serves Landing without resolving capacity or choosing an Offer", async () => {
    fixture = await independentFixture("after_click");
    await fixture.DB.prepare("UPDATE offers SET conversion_cap_enabled=1,total_cap=0 WHERE id=4").run();
    const result = await prepareIndependentEntry(fixture.env, independentInput(fixture));
    expect(result).toMatchObject({ ok: true, selectedOfferId: "", actualOfferId: "", landingId: "3" });
    const p = await capability(result);
    expect(p.stage).toBe("after_click");
    expect(p).not.toHaveProperty("chosenOfferId");
    const onward = await prepareIndependentContinuation(fixture.env, {
      capability: p,
      audience: runtimeOrigin,
      dimensions: runtimeDimensions,
      captureGeneration: "business:runtime-v1",
      nowMs: runtimeNow,
    });
    expect(onward.ok).toBe(false);
    expect(fixture.writeProgression).toHaveBeenCalledTimes(1);
  });
  it.each(["before_click", "after_click"] as const)(
    "delivers no-Landing %s directly with a locked final Offer token",
    async (stage) => {
      fixture = await independentFixture(stage, true);
      const putAttribution = recordAttribution(fixture);
      const result = await prepareIndependentEntry(fixture.env, independentInput(fixture));
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("entry failed");
      const f = fixture;
      expect(result).toMatchObject({ landingId: "", actualOfferId: "4", selectedOfferId: "4" });
      const url = new URL(result.response.headers.get("Location")!);
      expect(result.url).toBe(url.toString());
      expect(url.origin).toBe("https://offer.example");
      expect(url.searchParams.get("keep")).toBe("1");
      expect(url.searchParams.get("cost")).toBe("1.25");
      expect(url.searchParams.get("keyword")).toBe("root-keyword");
      // entryToken 仍为 ct3；出站 subid 换成短引用并持久化归因。
      expect(await createCt3().verify(result.entryToken, runtimeSecret, "")).toMatchObject({
        clickId: runtimeClick,
        offerId: "4",
        landingId: "",
        attributionLocked: true,
      });
      expect(decodeOutboundSubIdToUuid(url.searchParams.get("subid")!)).toBe(runtimeClick);
      expect(putAttribution).toHaveBeenCalledOnce();
      expect(putAttribution.mock.calls[0][0]).toMatchObject({
        clickId: runtimeClick,
        campaignId: "1",
        flowId: "2",
        offerId: "4",
        landingId: "",
        sourceId: "",
      });
      expect(f.writeProgression.mock.calls[0][0].blobs).toEqual(expect.arrayContaining(["offer_visit"]));
      expect(f.writeClick).not.toHaveBeenCalled();
      expect(f.unique).not.toHaveBeenCalled();
    },
  );
  it("rechecks capacity and attributes the actual alternative while retaining pool-chosen Before reference", async () => {
    const { fixture: f, result } = await entry();
    const putAttribution = recordAttribution(f);
    const p = await capability(result);
    await f.DB.prepare(
      "UPDATE offers SET conversion_cap_enabled=1,total_cap=0,alternative_offer_id='5' WHERE id=4",
    ).run();
    const onward = await prepareIndependentContinuation(f.env, {
      capability: p,
      audience: runtimeOrigin,
      dimensions: runtimeDimensions,
      captureGeneration: "business:runtime-v1",
      nowMs: runtimeNow,
    });
    expect(onward).toMatchObject({ ok: true, selectedOfferId: "4", actualOfferId: "5", landingId: "3" });
    if (!onward.ok) return;
    const url = new URL(onward.response.headers.get("Location")!);
    expect(url.origin).toBe("https://alternative.example");
    expect(decodeOutboundSubIdToUuid(url.searchParams.get("subid")!)).toBe(runtimeClick);
    expect(putAttribution).toHaveBeenCalledOnce();
    expect(putAttribution.mock.calls[0][0]).toMatchObject({
      clickId: runtimeClick,
      offerId: "5",
      flowId: "2",
      landingId: "3",
      campaignId: "1",
      sourceId: "",
    });
    expect(f.writeProgression.mock.calls.at(-1)![0].blobs[6]).toBe("5");
    expect(f.writeClick).not.toHaveBeenCalled();
    expect(f.unique).not.toHaveBeenCalled();
  });
  it("keeps old pools and old LP references after mutable schema/content edits", async () => {
    const { fixture: f, result } = await entry();
    const p = await capability(result);
    await f.DB.prepare("UPDATE flows SET schema_revision='new-revision' WHERE id=2").run();
    await f.DB.prepare("UPDATE landings SET html='new current HTML without CTA' WHERE id=3").run();
    await f.DB.prepare("INSERT INTO flow_offer_pool(flow_id,offer_id,weight,position) VALUES('2','5',100,0)").run();
    const onward = await prepareIndependentContinuation(f.env, {
      capability: p,
      audience: runtimeOrigin,
      dimensions: runtimeDimensions,
      captureGeneration: null,
      nowMs: runtimeNow,
    });
    expect(onward).toMatchObject({ ok: true, actualOfferId: "4" });
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["UPDATE campaigns SET state='inactive' WHERE id=1"],
    ["UPDATE campaigns SET archived_at='archived' WHERE id=1"],
    ["UPDATE flows SET state='inactive' WHERE id=2"],
    ["UPDATE flows SET landing_offer_mode='paired' WHERE id=2"],
    ["UPDATE landings SET archived_at='archived' WHERE id=3"],
    ["UPDATE landings SET state='paused' WHERE id=3"],
    ["UPDATE landings SET state='archived' WHERE id=3"],
    ["UPDATE offers SET status='paused' WHERE id=4"],
  ])("fails closed after current eligibility change: %s", async (sql) => {
    const { fixture: f, result } = await entry();
    const p = await capability(result);
    await f.DB.prepare(sql).run();
    expect(
      await prepareIndependentContinuation(f.env, {
        capability: p,
        audience: runtimeOrigin,
        dimensions: runtimeDimensions,
        captureGeneration: null,
        nowMs: runtimeNow,
      }),
    ).toMatchObject({ ok: false });
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
  });
  it.each([
    "javascript:alert(1)",
    "https://user:pass@offer.example/",
    "https://tracker.example/c/token",
    "https://TRACKER.example./cta/token",
  ])("rejects unsafe or looping final URL %s", async (url) => {
    fixture = await independentFixture("before_click", true);
    await fixture.DB.prepare("UPDATE offers SET url=? WHERE id=4").bind(url).run();
    expect(await prepareIndependentEntry(fixture.env, independentInput(fixture))).toMatchObject({ ok: false });
    expect(fixture.writeProgression).not.toHaveBeenCalled();
  });
  it.each(["missing-version", "unknown-stage", "unknown-landing", "unknown-offer", "wrong-audience"])(
    "rejects invalid continuation %s",
    async (kind) => {
      const { fixture: f, result } = await entry();
      const p = await capability(result);
      const altered = {
        ...p,
        ...(kind === "missing-version"
          ? { flowVersionId: "f".repeat(64) }
          : kind === "unknown-stage"
            ? { stage: "unsupported" }
            : kind === "unknown-landing"
              ? { landingId: "9" }
              : kind === "unknown-offer"
                ? { chosenOfferId: "9" }
                : { aud: "https://evil.example" }),
      };
      expect(
        await prepareIndependentContinuation(f.env, {
          capability: altered as typeof p,
          audience: runtimeOrigin,
          dimensions: runtimeDimensions,
          captureGeneration: null,
          nowMs: runtimeNow,
        }),
      ).toMatchObject({ ok: false });
      expect(f.writeProgression).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    { privacy: false },
    { collectClicks: false },
    { captureGeneration: null },
    { captureGeneration: "probe:00000000-0000-4000-8000-000000000000" },
  ])("skips producer when privacy/collect/gate forbids capture %o", async (flags) => {
    fixture = await independentFixture("before_click", true);
    expect(await prepareIndependentEntry(fixture.env, { ...independentInput(fixture), ...flags })).toMatchObject({
      ok: true,
    });
    expect(fixture.writeProgression).not.toHaveBeenCalled();
    expect(fixture.writeClick).not.toHaveBeenCalled();
  });
  it("preserves a successful response if progression write fails", async () => {
    fixture = await independentFixture("before_click", true);
    fixture.writeProgression.mockImplementation(() => {
      throw new Error("unavailable");
    });
    expect(await prepareIndependentEntry(fixture.env, independentInput(fixture))).toMatchObject({ ok: true });
  });
  it("lets a sticky callback select only eligible snapshot targets", async () => {
    fixture = await independentFixture("before_click", true);
    const binding = vi.fn().mockResolvedValue({ landingId: "", offerId: "9" });
    expect(await prepareIndependentEntry(fixture.env, { ...independentInput(fixture), binding })).toMatchObject({
      ok: false,
    });
    expect(binding).toHaveBeenCalled();
    expect(fixture.writeProgression).not.toHaveBeenCalled();
  });
  it("does not downgrade a configured but unavailable LP to a direct Offer", async () => {
    fixture = await independentFixture();
    await fixture.DB.prepare("UPDATE landings SET archived_at='archived' WHERE id=3").run();
    expect(await prepareIndependentEntry(fixture.env, independentInput(fixture))).toMatchObject({ ok: false });
  });
  it("rejects empty effective Offer pools without using the root token Offer", async () => {
    fixture = await independentFixture("before_click", true);
    const { flowVersionId: _hash, ...input } = fixture.version;
    const version = await saveFlowRuntimeVersion(fixture.DB, { ...input, offerPool: [] });
    expect(
      await prepareIndependentEntry(fixture.env, {
        ...independentInput(fixture),
        version,
        root: { ...fixture.root, offerId: "5" },
      }),
    ).toMatchObject({ ok: false });
  });
  it.each(["301", "meta", "js"])("preserves Offer response kind %s in progression", async (kind) => {
    fixture = await independentFixture("before_click", true);
    const putAttribution = recordAttribution(fixture);
    await fixture.DB.prepare("UPDATE offers SET redirect_type=? WHERE id=4").bind(kind).run();
    const result = await prepareIndependentEntry(fixture.env, independentInput(fixture));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("entry failed");
    const target = new URL(result.url!);
    expect(target.hostname).toBe("offer.example");
    expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(runtimeClick);
    expect(putAttribution).toHaveBeenCalledOnce();
    expect(putAttribution.mock.calls[0][0]).toMatchObject({ clickId: runtimeClick, offerId: "4", landingId: "" });
    expect(result.response.status).toBe(kind === "301" ? 301 : 200);
    expect(fixture.writeProgression.mock.calls[0][0].blobs[12]).toBe(kind === "301" ? "http301" : kind);
  });
  it("expands Campaign parameter templates from signed macros and protects final click attribution", async () => {
    fixture = await independentFixture("before_click", true);
    await fixture.DB.prepare("UPDATE campaigns SET parameters=?,use_title_as_keyword=1 WHERE id=1")
      .bind(
        JSON.stringify([
          { name: "kw", value: "{keyword}" },
          { name: "price", value: "{cost}" },
          { name: "original", value: "{source}" },
          { name: "subid", value: "attacker" },
          { name: "attrib", value: "{click_id}" },
        ]),
      )
      .run();
    const result = await prepareIndependentEntry(fixture.env, independentInput(fixture));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const url = new URL(result.response.headers.get("location")!);
    expect(url.searchParams.get("kw")).toBe("root-keyword");
    expect(url.searchParams.get("price")).toBe("1.25");
    expect(url.searchParams.get("original")).toBe("root-source");
    expect(url.searchParams.get("attrib")).toBe(url.searchParams.get("subid"));
    expect(url.searchParams.get("keyword")).toBe("root-keyword");
  });
  it.each(["bad-json", "[]".repeat(10001), JSON.stringify([{ name: "x", value: 1 }])])(
    "fails closed on corrupt current Campaign parameters %s",
    async (parameters) => {
      fixture = await independentFixture("before_click", true);
      await fixture.DB.prepare("UPDATE campaigns SET parameters=? WHERE id=1").bind(parameters).run();
      expect(await prepareIndependentEntry(fixture.env, independentInput(fixture))).toMatchObject({ ok: false });
      expect(fixture.writeProgression).not.toHaveBeenCalled();
    },
  );
  it.each([
    { unknown: "x" },
    { cost: "-1" },
    { cost: "9".repeat(512) },
    { keyword: "x".repeat(513) },
    { ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`sub_id_${i + 1}`, "x".repeat(512)])) },
  ])("rejects noncanonical/oversized direct Offer macros %o", async (macros) => {
    fixture = await independentFixture("before_click", true);
    expect(await prepareIndependentEntry(fixture.env, { ...independentInput(fixture), macros })).toMatchObject({
      ok: false,
    });
    expect(fixture.writeProgression).not.toHaveBeenCalled();
  });
  it("chooses only current active weighted targets from each immutable pool and applies a valid sticky choice", async () => {
    fixture = await independentFixture();
    await fixture.DB.prepare("INSERT INTO landings(id,name,html) VALUES(6,'Other Landing',?)").bind(runtimeHtml).run();
    const landing = (await saveLandingRuntimeVersion(fixture.DB, { landingId: "6", html: runtimeHtml }))!;
    const { flowVersionId: _hash, ...input } = fixture.version;
    const version = await saveFlowRuntimeVersion(fixture.DB, {
      ...input,
      landingPool: [
        ...input.landingPool,
        { landingId: "6", landingVersionId: landing.contentHash, weight: 100, position: 0 },
      ],
      offerPool: [...input.offerPool, { offerId: "5", weight: 100, position: 0 }],
    });
    const binding = vi.fn().mockResolvedValue({ landingId: "6", offerId: "5" });
    expect(
      await prepareIndependentEntry(fixture.env, { ...independentInput(fixture), version, binding }),
    ).toMatchObject({ ok: true, landingId: "6", actualOfferId: "5" });
    expect(binding.mock.calls[0][0]).toMatchObject({ eligibleLandingIds: ["3", "6"], eligibleOfferIds: ["4", "5"] });
  });
  it("chooses an After Offer at CTA from the old pool and lets the visitor binding select among eligible targets", async () => {
    fixture = await independentFixture("after_click");
    const { flowVersionId: _hash, ...input } = fixture.version;
    const version = await saveFlowRuntimeVersion(fixture.DB, {
      ...input,
      offerPool: [...input.offerPool, { offerId: "5", weight: 100, position: 0 }],
    });
    const result = await prepareIndependentEntry(fixture.env, { ...independentInput(fixture), version });
    const p = await capability(result);
    const binding = vi.fn().mockResolvedValue({ landingId: "3", offerId: "5" });
    expect(
      await prepareIndependentContinuation(fixture.env, {
        capability: p,
        audience: runtimeOrigin,
        dimensions: runtimeDimensions,
        captureGeneration: null,
        nowMs: runtimeNow,
        binding,
      }),
    ).toMatchObject({ ok: true, actualOfferId: "5" });
    expect(binding.mock.calls[0][0]).toMatchObject({
      stage: "cta",
      selectionStage: "after",
      eligibleOfferIds: ["4", "5"],
    });
  });
  it("refuses a continuation sticky choice that changes a fixed Before choice or Landing", async () => {
    const { fixture: f, result } = await entry();
    const p = await capability(result);
    for (const choice of [
      { landingId: "3", offerId: "5" },
      { landingId: "9", offerId: "4" },
    ]) {
      expect(
        await prepareIndependentContinuation(f.env, {
          capability: p,
          audience: runtimeOrigin,
          dimensions: runtimeDimensions,
          captureGeneration: null,
          nowMs: runtimeNow,
          binding: async () => choice,
        }),
      ).toMatchObject({ ok: false });
    }
  });
  it("skips current disabled collection after an older collecting capability", async () => {
    const { fixture: f, result } = await entry();
    const p = await capability(result);
    await f.DB.prepare("UPDATE flows SET collect_clicks=0 WHERE id=2").run();
    expect(
      await prepareIndependentContinuation(f.env, {
        capability: p,
        audience: runtimeOrigin,
        dimensions: runtimeDimensions,
        captureGeneration: "business:runtime-v1",
        nowMs: runtimeNow,
      }),
    ).toMatchObject({ ok: true });
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
  });
  it("rejects invalid clocks, unknown versions and a mismatched root Campaign or Flow", async () => {
    fixture = await independentFixture("before_click", true);
    const input = independentInput(fixture);
    for (const changes of [
      { nowMs: NaN },
      { version: { ...fixture.version, flowVersionId: "f".repeat(64) } },
      { root: { ...fixture.root, campaignId: "8" } },
      { root: { ...fixture.root, flowId: "8" } },
    ]) {
      expect(await prepareIndependentEntry(fixture.env, { ...input, ...changes })).toMatchObject({ ok: false });
    }
  });
  it("does not execute missing immutable LP content or an all-zero Landing pool", async () => {
    fixture = await independentFixture();
    const { flowVersionId: _hash, ...input } = fixture.version;
    for (const landingPool of [
      [{ ...input.landingPool[0], landingVersionId: "f".repeat(64) }],
      [{ ...input.landingPool[0], weight: 0 }],
    ]) {
      const version = await saveFlowRuntimeVersion(fixture.DB, { ...input, landingPool });
      expect(await prepareIndependentEntry(fixture.env, { ...independentInput(fixture), version })).toMatchObject({
        ok: false,
      });
    }
  });
  it("fails closed without retry when current eligibility cannot be queried", async () => {
    fixture = await independentFixture("before_click", true);
    const prepare = fixture.DB.prepare.bind(fixture.DB);
    const spy = vi.spyOn(fixture.DB, "prepare").mockImplementation((...args: unknown[]) => {
      const sql = String(args[0]);
      return sql.startsWith("SELECT id FROM offers")
        ? { bind: () => ({ all: async () => ({ success: false }) }) }
        : prepare(sql);
    });
    expect(await prepareIndependentEntry(fixture.env, independentInput(fixture))).toMatchObject({ ok: false });
    expect(spy.mock.calls.filter(([sql]) => String(sql).startsWith("SELECT id FROM offers"))).toHaveLength(1);
  });
});
