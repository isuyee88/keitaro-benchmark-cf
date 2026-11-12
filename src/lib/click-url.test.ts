import { describe, it, expect } from "vitest";
import { buildOfferRedirectUrl } from "./click-url";

describe("buildOfferRedirectUrl", () => {
  it("expands underscore token placeholders while preserving attribution against Network mappings", () => {
    const signed = `${"a_".repeat(11)}.payload_with_underscores`;
    const url = new URL(
      buildOfferRedirectUrl(
        "https://offer.example/path?tid={subid:_}&keep=a%26b#part",
        signed,
        "subid",
        { campaign_tracking: `prefix:${signed}`, language: "campaign" },
        { tid: "overwrite", campaign_tracking: "overwrite", language: "network" },
      ),
    );
    expect(url.searchParams.get("tid")).toBe(`${signed.slice(0, 22)}_${signed.slice(23)}`);
    expect(url.searchParams.get("campaign_tracking")).toBe(`prefix:${signed}`);
    expect(url.searchParams.get("language")).toBe("network");
    expect(url.searchParams.get("keep")).toBe("a&b");
    expect(url.hash).toBe("#part");
  });

  it("无 query → 追加 subid", () => {
    const u = new URL(buildOfferRedirectUrl("https://offer.example/landing", "tok.abc"));
    expect(u.searchParams.get("subid")).toBe("tok.abc");
  });

  it("已有 query/hash → 保留并覆盖 subid", () => {
    const u = new URL(buildOfferRedirectUrl("https://offer.example/p?a=1&subid=old#x", "new-token"));
    expect(u.searchParams.get("a")).toBe("1");
    expect(u.searchParams.get("subid")).toBe("new-token");
    expect(u.hash).toBe("#x");
  });

  it("campaign 参数映射与 tracking 开关写入出站 URL，subid 始终保持归因 token", () => {
    const url = new URL(
      buildOfferRedirectUrl("https://offer.example/p?subid=old", "click-token", "subid", {
        keyword: "summer sale",
        se_referrer: "https://source.example/path?a=1",
        custom_id: "42",
      }),
    );
    expect(url.searchParams.get("subid")).toBe("click-token");
    expect(url.searchParams.get("keyword")).toBe("summer sale");
    expect(url.searchParams.get("se_referrer")).toBe("https://source.example/path?a=1");
    expect(url.searchParams.get("custom_id")).toBe("42");
  });

  it("占位符 {subid} / {click_id} → 原地替换，不重复追加", () => {
    expect(buildOfferRedirectUrl("https://offer.example/p?click_id={subid}", "tok.abc")).toBe(
      "https://offer.example/p?click_id=tok.abc",
    );
    expect(buildOfferRedirectUrl("https://offer.example/p/{click_id}?x=1", "tok.abc")).toBe(
      "https://offer.example/p/tok.abc?x=1",
    );
  });

  it("签名 token 占位符优先于同名的 Campaign 参数映射", () => {
    const url = new URL(
      buildOfferRedirectUrl("https://offer.example/p?aff_sub={subid}", "signed-click-token", "subid", {
        aff_sub: "untrusted-value",
      }),
    );
    expect(url.searchParams.get("aff_sub")).toBe("signed-click-token");
  });

  it("非法 URL → 原样返回（不回显/不拼用户目标）", () => {
    expect(buildOfferRedirectUrl("not a url", "tok")).toBe("not a url");
  });
});
