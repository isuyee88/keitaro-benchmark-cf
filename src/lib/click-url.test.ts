import { describe, it, expect } from "vitest";
import { buildOfferRedirectUrl } from "./click-url";

describe("buildOfferRedirectUrl", () => {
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

  it("占位符 {subid} / {click_id} → 原地替换，不重复追加", () => {
    expect(buildOfferRedirectUrl("https://offer.example/p?click_id={subid}", "tok.abc")).toBe(
      "https://offer.example/p?click_id=tok.abc",
    );
    expect(buildOfferRedirectUrl("https://offer.example/p/{click_id}?x=1", "tok.abc")).toBe(
      "https://offer.example/p/tok.abc?x=1",
    );
  });

  it("非法 URL → 原样返回（不回显/不拼用户目标）", () => {
    expect(buildOfferRedirectUrl("not a url", "tok")).toBe("not a url");
  });
});
