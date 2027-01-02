import { describe, expect, it } from "vitest";
import { FIRST_PARTY_CID_COOKIE } from "../../shared/tracking-contracts";
import {
  buildFirstPartyClickCookie,
  extractCanonicalAttributionContext,
  extractExternalClickId,
  readFirstPartyClickCookie,
} from "./attribution-extractor";

describe("#1955 Phase 1: multi-platform ClickID extractor & __kcf_cid cookie", () => {
  it("extracts gclid, wbraid, gbraid, rdt_cid, msclkid, fbclid, ttclid by default priority", () => {
    expect(extractExternalClickId(new URL("https://p.isuyee.com/c/1?wbraid=wb_1&gclid=gc_1"))).toEqual({
      extClickId: "gc_1",
      extIdType: "gclid",
      matchedParam: "gclid",
    });
    expect(extractExternalClickId(new URL("https://p.isuyee.com/c/1?wbraid=wb_ios_888"))).toEqual({
      extClickId: "wb_ios_888",
      extIdType: "wbraid",
      matchedParam: "wbraid",
    });
    expect(extractExternalClickId(new URL("https://p.isuyee.com/c/1?gbraid=gb_ios_777"))).toEqual({
      extClickId: "gb_ios_777",
      extIdType: "gbraid",
      matchedParam: "gbraid",
    });
    expect(extractExternalClickId(new URL("https://p.isuyee.com/c/1?rdt_cid=rdt_999&subid1=s1"))).toEqual({
      extClickId: "rdt_999",
      extIdType: "rdt_cid",
      matchedParam: "rdt_cid",
    });
    expect(extractExternalClickId(new URL("https://p.isuyee.com/c/1?msclkid=ms_123"))).toEqual({
      extClickId: "ms_123",
      extIdType: "msclkid",
      matchedParam: "msclkid",
    });
  });

  it("respects source-configured click_id_params priority over defaults", () => {
    const url = new URL("https://p.isuyee.com/c/1?gclid=gc_1&rdt_cid=rdt_priority");
    expect(extractExternalClickId(url, ["rdt_cid", "gclid"])).toEqual({
      extClickId: "rdt_priority",
      extIdType: "rdt_cid",
      matchedParam: "rdt_cid",
    });
  });

  it("packs canonical attribution context including targetingDomainId, subids, and Consent Mode v2", () => {
    const url = new URL(
      "https://p.isuyee.com/c/1?wbraid=wb_1&targetingDomainId=dom_42&subid1=p1&sub_id_4=kw4&ad_user_data=granted&ad_personalization=denied",
    );
    const ctx = extractCanonicalAttributionContext({
      clickId: "clk.abc123",
      url,
      trafficSourceId: "src-google",
      ip: "203.0.113.10",
      ua: "Mozilla/5.0",
    });
    expect(ctx).toEqual({
      clickId: "clk.abc123",
      trafficSourceId: "src-google",
      extClickId: "wb_1",
      extIdType: "wbraid",
      attributionMeta: {
        ip: "203.0.113.10",
        ua: "Mozilla/5.0",
        targetingDomainId: "dom_42",
        subid1: "p1",
        subId4: "kw4",
        consent: { adUserData: "granted", adPersonalization: "denied" },
      },
    });
  });

  it("round-trips First-Party __kcf_cid cookie and blocks injection characters", () => {
    const header = buildFirstPartyClickCookie("clk.abc_123-XYZ", { secure: true });
    expect(header).toBe(
      `${FIRST_PARTY_CID_COOKIE}=clk.abc_123-XYZ; Path=/; Max-Age=604800; HttpOnly; Secure; SameSite=Lax`,
    );
    expect(readFirstPartyClickCookie(`ct=old; ${header}`)).toBe("clk.abc_123-XYZ");
    expect(buildFirstPartyClickCookie("bad;injected=1")).toBeNull();
    expect(readFirstPartyClickCookie(`${FIRST_PARTY_CID_COOKIE}=bad value\r\n`)).toBeNull();
  });
});
