import { describe, expect, it } from "vitest";
import {
  ATTR_COOKIE_NAME,
  VISITOR_COOKIE_NAME,
  extractEntryAdParams,
  mergeVisitorAttr,
  mintVisitorAttrCookie,
  mintVisitorIdCookie,
  readVisitorAttrCookie,
  readVisitorIdCookie,
} from "./visitor-session-cookie";

const ENV = {
  CLICK_TOKEN_SECRET: "secret-current-1234567890",
  CLICK_TOKEN_SECRET_PREVIOUS: "secret-prev-0987654321",
};

describe("src/lib/visitor-session-cookie", () => {
  it("mints and reads host-only _tc_vid cookie without Domain attribute", () => {
    const header = mintVisitorIdCookie("vid_abc123", true);
    expect(header).toContain(`${VISITOR_COOKIE_NAME}=vid_abc123`);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Secure");
    expect(header).not.toContain("Domain=");

    const req = new Request("https://p.isuyee.com/lp/b", {
      headers: { Cookie: `${VISITOR_COOKIE_NAME}=vid_abc123; other=1` },
    });
    expect(readVisitorIdCookie(req)).toBe("vid_abc123");
  });

  it("extracts inbound ad-platform params and ignores clean internal URLs", () => {
    const withAds = extractEntryAdParams(
      new URL("https://p.isuyee.com/lp/a?gclid=G123&external_id=EXT9&sub_id_1=kw1&source=42"),
      { landingId: "10", campaignId: "59" },
    );
    expect(withAds).toMatchObject({
      gclid: "G123",
      externalId: "EXT9",
      sub1: "kw1",
      sourceId: "42",
      campaignId: "59",
      entryLandingId: "10",
    });

    const clean = extractEntryAdParams(new URL("https://p.isuyee.com/lp/b"));
    expect(clean).toBeNull();

    // Inbound ?click_id= is our own tracker ID, not an ad-platform externalId
    expect(extractEntryAdParams(new URL("https://p.isuyee.com/lp/b?click_id=abc123"))).toBeNull();
  });

  it("preserves A entry params across B -> C -> D, partial-merges sub params, and overwrites on fresh ad click", () => {
    const stepA = mergeVisitorAttr(null, {
      entry: { gclid: "OLD_G", externalId: "EXT1", campaignId: "59", entryLandingId: "A", entryTs: 100 },
      landingId: "A",
      nowSec: 100,
    });
    const reloadA = mergeVisitorAttr(stepA, { landingId: "A", nowSec: 105 });
    expect(reloadA.trail.map((t) => t.lid)).toEqual(["A"]);

    // Internal link with only ?sub_id_1= must partial-merge without wiping gclid/externalId
    const stepB = mergeVisitorAttr(reloadA, { entry: { sub1: "kw2" }, landingId: "B", nowSec: 110 });
    expect(stepB.entry.gclid).toBe("OLD_G");
    expect(stepB.entry.externalId).toBe("EXT1");
    expect(stepB.entry.sub1).toBe("kw2");

    const stepC = mergeVisitorAttr(stepB, { landingId: "C", nowSec: 120 });
    const stepD = mergeVisitorAttr(stepC, { landingId: "D", activeClickId: "clk.123", nowSec: 130 });
    expect(stepD.entry.gclid).toBe("OLD_G");
    expect(stepD.entry.externalId).toBe("EXT1");
    expect(stepD.trail.map((t) => t.lid)).toEqual(["A", "B", "C", "D"]);
    expect(stepD.activeClickId).toBe("clk.123");

    // Fresh ad click overwrites entry params while keeping trail
    const fresh = mergeVisitorAttr(stepD, {
      entry: { gclid: "NEW_G", externalId: "EXT2", entryLandingId: "E", entryTs: 200 },
      landingId: "E",
      nowSec: 200,
    });
    expect(fresh.entry.gclid).toBe("NEW_G");
    expect(fresh.entry.externalId).toBe("EXT2");
    expect(fresh.trail.map((t) => t.lid)).toEqual(["A", "B", "C", "D", "E"]);
  });

  it("signs, verifies with secret rotation, rejects tampered cookies, and caps byte size <= 1024", async () => {
    let state = mergeVisitorAttr(null, {
      entry: { gclid: "G".repeat(80), externalId: "E".repeat(80), sub1: "S".repeat(80) },
      landingId: "L0",
      nowSec: 1000,
    });
    for (let i = 1; i <= 12; i++) {
      state = mergeVisitorAttr(state, { landingId: `L${i}`, nowSec: 1000 + i });
    }
    expect(state.trail.length).toBeLessThanOrEqual(8);

    const setCookie = await mintVisitorAttrCookie(ENV, state, true);
    expect(setCookie).toBeTruthy();
    const rawPair = setCookie!.split(";")[0];
    expect(new TextEncoder().encode(rawPair).length).toBeLessThanOrEqual(1024);

    // Valid read with current secret
    const req = new Request("https://p.isuyee.com/lp/d", { headers: { Cookie: rawPair } });
    const verified = await readVisitorAttrCookie(ENV, req);
    expect(verified?.entry.gclid).toBe("G".repeat(80));
    expect(verified?.trail.at(-1)?.lid).toBe("L12");

    // Secret rotation: signed by previous secret still verifies
    const prevCookie = await mintVisitorAttrCookie(
      { CLICK_TOKEN_SECRET: ENV.CLICK_TOKEN_SECRET_PREVIOUS },
      state,
      true,
    );
    const rotReq = new Request("https://p.isuyee.com/lp/d", { headers: { Cookie: prevCookie!.split(";")[0] } });
    expect((await readVisitorAttrCookie(ENV, rotReq))?.entry.gclid).toBe("G".repeat(80));

    // Tampered cookie fails closed to null
    const tamperedReq = new Request("https://p.isuyee.com/lp/d", {
      headers: { Cookie: `${ATTR_COOKIE_NAME}=tampered.payload` },
    });
    expect(await readVisitorAttrCookie(ENV, tamperedReq)).toBeNull();
  });
});
