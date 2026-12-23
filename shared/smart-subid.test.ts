import { describe, expect, it } from "vitest";
import { detectAffiliateSubIdRule, injectSubIdAfterOfferId } from "./smart-subid";

describe("shared/smart-subid", () => {
  it("intelligently matches affiliate networks by domain and query fingerprints", () => {
    expect(detectAffiliateSubIdRule("https://brand.sjv.io/c/12345/67890/1111?offer_id=55210")).toMatchObject({
      networkId: "impact",
      subIdParam: "subId1",
      matchedBy: "url_host",
    });
    expect(detectAffiliateSubIdRule("https://www.anrdoezrs.net/click-100-200?offer_id=10492&src=lp")).toMatchObject({
      networkId: "cj-affiliate",
      subIdParam: "sid",
      matchedBy: "url_host",
    });
    expect(detectAffiliateSubIdRule("https://www.awin1.com/cread.php?awinmid=6610&awinaffid=99")).toMatchObject({
      networkId: "awin",
      subIdParam: "clickref",
      matchedBy: "url_host",
    });
    expect(detectAffiliateSubIdRule("https://track.partner.example/aff_c?offer_id=88421&aff_id=42")).toMatchObject({
      networkId: "hasoffers-tune",
      subIdParam: "aff_sub",
      matchedBy: "url_query",
    });
    expect(detectAffiliateSubIdRule("https://trk.brand.example/click?oid=33912&affid=77&src=top")).toMatchObject({
      networkId: "everflow",
      subIdParam: "sub1",
      matchedBy: "url_query",
    });
    expect(detectAffiliateSubIdRule("https://click.linksynergy.com/deeplink?id=abc&offerid=777&murl=x")).toMatchObject({
      networkId: "rakuten-advertising",
      subIdParam: "u1",
      matchedBy: "url_host",
    });
  });

  it("places Sub ID immediately after the Offer ID parameter without duplicating existing keys", () => {
    const hasoffers = injectSubIdAfterOfferId(
      "https://track.hasoffers.com/aff_c?offer_id=88421&aff_id=42&source=lp#promo",
      "clk_sub_9001",
    );
    expect(hasoffers.url).toBe(
      "https://track.hasoffers.com/aff_c?offer_id=88421&aff_sub=clk_sub_9001&aff_id=42&source=lp#promo",
    );
    expect(hasoffers.insertedAfterKey).toBe("offer_id");

    const awin = injectSubIdAfterOfferId(
      "https://www.awin1.com/cread.php?awinmid=6610&awinaffid=99&clickref=old_val&ued=https%3A%2F%2Fshop.example",
      "clk_new_42",
    );
    expect(awin.url).toBe(
      "https://www.awin1.com/cread.php?awinmid=6610&clickref=clk_new_42&awinaffid=99&ued=https%3A%2F%2Fshop.example",
    );
    expect(awin.insertedAfterKey).toBe("awinmid");

    const everflow = injectSubIdAfterOfferId(
      "https://trk.demo.example/click?affid=77&oid=33912&source=hero",
      "ef_clk_7",
    );
    expect(everflow.url).toBe("https://trk.demo.example/click?affid=77&oid=33912&sub1=ef_clk_7&source=hero");
    expect(everflow.insertedAfterKey).toBe("oid");
  });

  it("honors explicit network hint, custom Sub ID param override, and append placement", () => {
    const byNetwork = injectSubIdAfterOfferId("https://go.custom.example/?offer_id=123&k=v", "cid_1", {
      networkHint: "partnerboost",
    });
    expect(byNetwork.url).toBe("https://go.custom.example/?offer_id=123&uid=cid_1&k=v");
    expect(byNetwork.match.matchedBy).toBe("network");

    const byOverride = injectSubIdAfterOfferId("https://brand.sjv.io/c/1/2/3?offer_id=55&k=v", "cid_2", {
      customSubIdParam: "my_sub",
      placement: "append",
    });
    expect(byOverride.url).toBe("https://brand.sjv.io/c/1/2/3?offer_id=55&k=v&my_sub=cid_2");
    expect(byOverride.match.matchedBy).toBe("override");
    expect(byOverride.insertedAfterKey).toBeNull();
  });

  it("replaces {subid} or {click_id} placeholders in-place when present", () => {
    const res = injectSubIdAfterOfferId("https://go.pb.com/c?offer_id=99&uid={click_id}&ref=lp", "cid_abc");
    expect(res.replacedMacro).toBe(true);
    expect(res.url).toBe("https://go.pb.com/c?offer_id=99&uid=cid_abc&ref=lp");
  });
});
