import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareIndependentContinuation, prepareIndependentEntry } from "./independent-runtime";
import { verifyCtaToken } from "./cta-token";
import { createCt3 } from "./ct3";
import { saveFlowRuntimeVersion } from "./runtime-versions";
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
  it("selects Before at entry, preserves original Landing HTML and signs snapshot/root references", async () => {
    const { fixture: f, result } = await entry();
    expect(result).toMatchObject({
      landingId: "3",
      selectedOfferId: "4",
      actualOfferId: "4",
      selectionStage: "before",
    });
    expect(rewrite).toHaveBeenCalledWith(runtimeHtml, expect.stringContaining(`${runtimeOrigin}/cta/`));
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
      const { fixture: f, result } = await entry(stage, true);
      expect(result).toMatchObject({ landingId: "", actualOfferId: "4", selectedOfferId: "4" });
      const url = new URL(result.response.headers.get("Location")!);
      expect(url.origin).toBe("https://offer.example");
      expect(url.searchParams.get("keep")).toBe("1");
      expect(url.searchParams.get("cost")).toBe("1.25");
      expect(url.searchParams.get("keyword")).toBe("root-keyword");
      const p = await createCt3().verify(url.searchParams.get("subid")!, runtimeSecret, "");
      expect(p).toMatchObject({ clickId: runtimeClick, offerId: "4", landingId: "", attributionLocked: true });
      expect(f.writeProgression.mock.calls[0][0].blobs).toEqual(expect.arrayContaining(["offer_visit"]));
      expect(f.writeClick).not.toHaveBeenCalled();
      expect(f.unique).not.toHaveBeenCalled();
    },
  );
  it("rechecks capacity and attributes the actual alternative while retaining pool-chosen Before reference", async () => {
    const { fixture: f, result } = await entry();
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
    const token = await createCt3().verify(url.searchParams.get("subid")!, runtimeSecret, "");
    expect(token).toMatchObject({
      clickId: runtimeClick,
      offerId: "5",
      flowId: "2",
      landingId: "3",
      attributionLocked: true,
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
});
