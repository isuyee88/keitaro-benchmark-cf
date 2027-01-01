import { describe, expect, it } from "vitest";
import { normalizeClickInput } from "./click-input";

describe("one normalized click input", () => {
  it("uses search Referrer keyword only when no keyword alias is present", () => {
    const headers = new Headers({ referer: "https://www.google.com/search?q=shoes" });
    const inferred = normalizeClickInput({ url: new URL("https://track.test/c/t"), headers });
    expect(inferred.canonical.keyword).toBe("shoes");
    expect(inferred.values.keyword).toEqual({ state: "available", value: "shoes" });
    for (const [query, aliases] of [
      ["?keyword=", undefined],
      ["?kw=", { keyword: ["kw"] }],
    ] as const) {
      const explicit = normalizeClickInput({
        url: new URL(`https://track.test/c/t${query}`),
        headers,
        campaignAliases: aliases ? { keyword: [...aliases.keyword] } : undefined,
      });
      expect(explicit.canonical.keyword).toBe("");
    }
  });

  it("uses the same maintained search domains as click log inference", () => {
    for (const [host, expected] of [
      ["google.zz", ""],
      ["search.yahoo.co.jp", "yahoo"],
      ["search.brave.com", "brave"],
    ]) {
      const input = normalizeClickInput({
        url: new URL("https://track.test/c/t"),
        headers: new Headers({ referer: `https://${host}/search?q=shoes` }),
      });
      expect(input.values.search_engine).toEqual({ state: "available", value: expected });
    }
  });

  it("resolves Campaign, Source, canonical and Global aliases in a fixed order", () => {
    const input = normalizeClickInput({
      url: new URL(
        "https://track.test/c/t?kw=campaign&source_kw=source&keyword=canonical&global_kw=global&cost_param=0.25",
      ),
      campaignAliases: { keyword: ["kw"], cost: ["cost_param"] },
      sourceAliases: { keyword: ["source_kw"] },
      globalAliases: { keyword: ["global_kw"] },
    });
    expect(input.canonical).toMatchObject({ keyword: "campaign", cost: "0.25" });
    expect(input.values.keyword).toEqual({ state: "available", value: "campaign" });
    expect(input.parameters.keyword).toBe("canonical");
  });

  it("does not treat an explicit empty Campaign alias as the Global value", () => {
    const input = normalizeClickInput({
      url: new URL("https://track.test/c/t?kw=&keyword=fallback"),
      campaignAliases: { keyword: ["kw"] },
    });
    expect(input.canonical.keyword).toBe("");
    expect(input.values.keyword).toEqual({ state: "available", value: "" });
  });

  it("keeps Sub ID 1–10 separate, drops removed slots and retains only first-slot legacy attribution", () => {
    const input = normalizeClickInput({
      url: new URL("https://track.test/c/t?sub_id_2=second&last=tenth&gone=x&sub_id_1=first"),
      campaignAliases: { sub_id_10: ["last"], sub_id_30: ["gone"] },
    });
    expect(input.canonical.sub_id_1).toBe("first");
    expect(input.canonical.sub_id_2).toBe("second");
    expect(input.canonical.sub_id_10).toBe("tenth");
    expect(input.canonical).not.toHaveProperty("sub_id_30");
    expect(input.values.subid).toEqual({ state: "available", value: "first" });
    expect(normalizeClickInput({ url: new URL("https://track.test/c/t?sub_id_2=second") }).canonical.sub_id_1).toBe("");
  });

  it("does not confuse postback subid with a Campaign's explicitly mapped first Sub ID", () => {
    const input = normalizeClickInput({
      url: new URL("https://track.test/c/t?subid=signed-token&aff_sub=channel"),
      campaignAliases: { sub_id_1: ["aff_sub"] },
    });
    expect(input.canonical.sub_id_1).toBe("channel");
  });

  it("recognizes sub1..sub5 and subid1..subid5 canonical aliases without explicit configuration", () => {
    const shortNames = normalizeClickInput({
      url: new URL("https://track.test/c/t?sub1=a1&sub2=a2&sub3=a3&sub4=a4&sub5=a5"),
    });
    expect(shortNames.canonical.sub_id_1).toBe("a1");
    expect(shortNames.canonical.sub_id_2).toBe("a2");
    expect(shortNames.canonical.sub_id_3).toBe("a3");
    expect(shortNames.canonical.sub_id_4).toBe("a4");
    expect(shortNames.canonical.sub_id_5).toBe("a5");

    const subidNames = normalizeClickInput({
      url: new URL("https://track.test/c/t?subid1=b1&subid2=b2&subid3=b3&subid4=b4&subid5=b5"),
    });
    expect(subidNames.canonical.sub_id_1).toBe("b1");
    expect(subidNames.canonical.sub_id_2).toBe("b2");
    expect(subidNames.canonical.sub_id_3).toBe("b3");
    expect(subidNames.canonical.sub_id_4).toBe("b4");
    expect(subidNames.canonical.sub_id_5).toBe("b5");
  });

  it("uses an explicit fallback only when no inbound source is present", () => {
    expect(normalizeClickInput({ url: new URL("https://track.test/c/t"), sourceFallback: "12" }).canonical.source).toBe(
      "12",
    );
    expect(
      normalizeClickInput({ url: new URL("https://track.test/c/t?source_id="), sourceFallback: "12" }).canonical.source,
    ).toBe("");
  });

  it("takes actual Cloudflare GEO and IP input rather than spoofed query dimensions", () => {
    const input = normalizeClickInput({
      url: new URL("https://track.test/c/t?country=RU&region=FAKE&ip=1.2.3.4"),
      ip: "2001:db8::9",
      cf: {
        country: "us",
        regionCode: "NY",
        region: "New York",
        city: "New York",
        timezone: "America/New_York",
        asOrganization: "Example ISP",
        asn: 64500,
      },
    });
    expect(input.values.country).toEqual({ state: "available", value: "US" });
    expect(input.values.region).toEqual({ state: "available", value: "US_NY" });
    expect(input.values.city).toEqual({ state: "available", value: "New York" });
    expect(input.values.isp).toEqual({ state: "available", value: "Example ISP" });
    expect(input.values.ip).toEqual({ state: "available", value: "2001:db8::9" });
    expect(input.values.proxy).toMatchObject({ state: "unavailable" });
    expect(input.values.operator).toMatchObject({ state: "unavailable" });
  });

  it("leaves absent GEO unknown while missing request parameters are known empty", () => {
    const input = normalizeClickInput({ url: new URL("https://track.test/c/t") });
    expect(input.values.country).toMatchObject({ state: "unavailable", reason: "not_provided" });
    expect(input.values.keyword).toEqual({ state: "available", value: "" });
    expect(input.values.referrer).toEqual({ state: "available", value: "" });
    expect(input.values.empty_referrer).toEqual({ state: "available", value: "true" });
    expect(input.values.ip).toMatchObject({ state: "unavailable" });
  });

  it("extracts observable UA versions/model and preferred language", () => {
    const input = normalizeClickInput({
      url: new URL("https://track.test/c/t"),
      headers: new Headers({
        "user-agent":
          "Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A) AppleWebKit/537.36 Chrome/120.0.1.2 Mobile Safari/537.36",
        "accept-language": "en-US,en;q=0.9,fr;q=0.7",
        referer: "https://www.google.com/search?q=shoe",
        "x-requested-with": "com.example.app",
      }),
    });
    expect(input.values.device).toEqual({ state: "available", value: "mobile" });
    expect(input.values.device_model).toEqual({ state: "available", value: "Pixel 7" });
    expect(input.values.browser_version).toEqual({ state: "available", value: "120.0.1.2" });
    expect(input.values.os_version).toEqual({ state: "available", value: "13" });
    expect(input.values.language).toEqual({ state: "available", value: "en" });
    expect(input.values.browser_locale).toEqual({ state: "available", value: "en-US" });
    expect(input.values.search_engine).toEqual({ state: "available", value: "google" });
    expect(input.values.site).toEqual({ state: "available", value: "www.google.com" });
  });

  it("does not classify a suffix-spoofed referrer as a search engine", () => {
    const input = normalizeClickInput({
      url: new URL("https://track.test/c/t"),
      headers: new Headers({ referer: "https://evilgoogle.com/search" }),
    });
    expect(input.values.search_engine).toEqual({ state: "available", value: "" });
  });

  it("uses se_referrer for the Search engine filter while keeping the actual Referer", () => {
    const input = normalizeClickInput({
      url: new URL("https://track.test/c/t?se_referrer=" + encodeURIComponent("https://www.bing.com/search?q=shoe")),
      headers: new Headers({ referer: "https://www.google.com/search?q=shoe" }),
    });
    expect(input.values.search_engine).toEqual({ state: "available", value: "bing" });
    expect(input.values.referrer).toEqual({ state: "available", value: "https://www.google.com/search?q=shoe" });
    expect(input.values.site).toEqual({ state: "available", value: "www.google.com" });
  });

  it("preserves explicit empty or invalid se_referrer instead of falling back to the header", () => {
    for (const [value, expected] of [
      ["", { state: "available", value: "" }],
      ["javascript:alert(1)", { state: "unavailable", reason: "invalid" }],
    ] as const) {
      const input = normalizeClickInput({
        url: new URL("https://track.test/c/t?se_referrer=" + encodeURIComponent(value)),
        headers: new Headers({ referer: "https://www.google.com/search" }),
      });
      expect(input.values.search_engine).toEqual(expected);
    }
  });

  it("bounds Source once so filters, attribution and outbound macros share the same value", () => {
    const source = "a".repeat(200);
    const input = normalizeClickInput({ url: new URL(`https://track.test/c/t?source=${source}`) });
    expect(input.canonical.source).toBe(source.slice(0, 128));
    expect(input.values.sourceid).toEqual({ state: "available", value: source.slice(0, 128) });
  });

  it("keeps unknown versions/model unavailable rather than fabricating them", () => {
    const input = normalizeClickInput({
      url: new URL("https://track.test/c/t"),
      headers: new Headers({ "user-agent": "Custom agent" }),
    });
    expect(input.values.os_version).toMatchObject({ state: "unavailable" });
    expect(input.values.device_model).toMatchObject({ state: "unavailable" });
    expect(input.values.browser_version).toMatchObject({ state: "unavailable" });
  });

  it("uses an explicit configured Bot result without inventing provider data", () => {
    const input = normalizeClickInput({ url: new URL("https://track.test/c/t?proxy=true"), isBot: true });
    expect(input.values.bot).toEqual({ state: "available", value: "true" });
    expect(input.values.device).toEqual({ state: "available", value: "bot" });
    expect(input.values.proxy).toMatchObject({ state: "unavailable", reason: "provider_unavailable" });
    expect(input.values.connection_type).toMatchObject({ state: "unavailable" });
  });

  it("cleans and bounds data without accepting prototype properties", () => {
    const input = normalizeClickInput({
      url: new URL(
        "https://track.test/c/t?keyword=%00a%0Ab&constructor=bad&__proto__=polluted&long=" + "x".repeat(3000),
      ),
    });
    expect(input.canonical.keyword).toBe("ab");
    expect(input.parameters.long).toHaveLength(2048);
    expect(Object.prototype).not.toHaveProperty("polluted");
    expect(input.parameters).not.toHaveProperty("__proto__");
  });

  it("normalizes IPv4-mapped IPv6 and rejects invalid IP text", () => {
    expect(normalizeClickInput({ url: new URL("https://track.test/c/t"), ip: "::ffff:192.0.2.2" }).values.ip).toEqual({
      state: "available",
      value: "192.0.2.2",
    });
    expect(normalizeClickInput({ url: new URL("https://track.test/c/t"), ip: "not-an-ip" }).values.ip).toMatchObject({
      state: "unavailable",
      reason: "invalid",
    });
  });

  it("extracts SamsungBrowser version and Android model without ua-parser-js", () => {
    const input = normalizeClickInput({
      url: new URL("https://track.test/c/t"),
      headers: new Headers({
        "user-agent":
          "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Mobile Safari/537.36",
      }),
    });
    expect(input.values.device_model).toEqual({ state: "available", value: "SM-S918B" });
    expect(input.values.os_version).toEqual({ state: "available", value: "14" });
    expect(input.values.browser_version).toEqual({ state: "available", value: "25.0" });

    // UA-frozen "K" must not be reported as a literal device model
    const frozen = normalizeClickInput({
      url: new URL("https://track.test/c/t"),
      headers: new Headers({
        "user-agent":
          "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
      }),
    });
    expect(frozen.values.device_model).toMatchObject({ state: "unavailable" });
    expect(frozen.values.browser_version).toEqual({ state: "available", value: "124.0.0.0" });

    // iOS Safari & Windows Edge version extraction without ua-parser-js
    const ios = normalizeClickInput({
      url: new URL("https://track.test/c/t"),
      headers: new Headers({
        "user-agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      }),
    });
    expect(ios.values.device_model).toEqual({ state: "available", value: "iPhone" });
    expect(ios.values.os_version).toEqual({ state: "available", value: "17.5.1" });
    expect(ios.values.browser_version).toEqual({ state: "available", value: "17.5" });

    const edge = normalizeClickInput({
      url: new URL("https://track.test/c/t"),
      headers: new Headers({
        "user-agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 Edg/125.0.2535.67",
      }),
    });
    expect(edge.values.os_version).toEqual({ state: "available", value: "10.0" });
    expect(edge.values.browser_version).toEqual({ state: "available", value: "125.0.2535.67" });
  });

  it("recognizes camelCase and common aliases for external_id, ad_campaign_id, and creative_id", () => {
    const input = normalizeClickInput({
      url: new URL("https://track.test/c/t?externalId=ext-1&adCampaignId=adc-2&creativeId=cr-3"),
    });
    expect(input.canonical.external_id).toBe("ext-1");
    expect(input.canonical.ad_campaign_id).toBe("adc-2");
    expect(input.canonical.creative_id).toBe("cr-3");
  });

  it("maps Reddit Ads rdt_cid, campaign_id, and ad_id into canonical external_id, ad_campaign_id, and creative_id", () => {
    const input = normalizeClickInput({
      url: new URL(
        "https://reviews.chuanfly.com/c/rdt-vac-us?utm_source=reddit&utm_medium=paid_social&campaign_id=cmp_101&adgroup_id=ag_202&ad_id=ad_303&rdt_cid=rdt_click_999",
      ),
      globalAliases: { sub_id_1: "adgroup_id", sub_id_2: "adgroup_name" },
    });
    expect(input.canonical.external_id).toBe("rdt_click_999");
    expect(input.canonical.ad_campaign_id).toBe("cmp_101");
    expect(input.canonical.creative_id).toBe("ad_303");
    expect(input.canonical.source).toBe("reddit");
    expect(input.canonical.sub_id_1).toBe("ag_202");
  });
});
