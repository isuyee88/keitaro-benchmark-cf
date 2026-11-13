import { describe, expect, it } from "vitest";
import { networkOfferOutboundParams, parseNetworkOfferParameters } from "./network-offer-parameters";
import { buildOfferRedirectUrl } from "./click-url";

describe("Network Offer parameter boundary", () => {
  it("preserves complete signed values and omits an oversized expansion instead of truncating its token", () => {
    const signed = `${"a".repeat(22)}.${"b".repeat(500)}`;
    const params = networkOfferOutboundParams(
      [
        { name: "plain", value: "{click_id}" },
        { name: "prefixed", value: "id:{subid}" },
        { name: "oversized", value: `${"x".repeat(1800)}{click_id}` },
      ],
      signed,
      {},
    );
    expect(params.plain).toBe(signed);
    expect(params.prefixed).toBe(`id:${signed}`);
    expect(params.oversized).toBeUndefined();
  });

  it("expands the Keitaro underscore modifier only at the fixed ct3 separator", () => {
    const token = `${"a_".repeat(11)}.payload_with_underscores`;
    const params = networkOfferOutboundParams(
      [
        { name: "tid", value: "{SUBID:_}" },
        { name: "normal", value: "{click_id}" },
        { name: "click_id", value: "{click_id}" },
      ],
      token,
      {},
    );
    expect(params.tid).toBe(`${token.slice(0, 22)}_${token.slice(23)}`);
    expect(params.normal).toBe(token);
    expect(params.click_id).toBe(token);
  });

  it("replaces duplicate target keys once while keeping unrelated query values and fragments", () => {
    const params = networkOfferOutboundParams(
      [
        { name: "tid", value: "unused" },
        { name: "tid", value: "{click_id}" },
        { name: "context", value: "{keyword}" },
      ],
      "signed-token",
      { keyword: "a%20 & 中/#" },
    );
    const url = new URL(
      buildOfferRedirectUrl(
        "https://offer.example/path?tid=old&tid=duplicate&keep=a%26b#part",
        "signed-token",
        "subid",
        params,
      ),
    );
    expect(url.searchParams.getAll("tid")).toEqual(["signed-token"]);
    expect(url.searchParams.get("context")).toBe("a%20 & 中/#");
    expect(url.searchParams.get("keep")).toBe("a&b");
    expect(url.hash).toBe("#part");
  });

  it.each([
    null,
    undefined,
    "",
    "{bad",
    "null",
    "{}",
    "x".repeat(20_001),
    Array.from({ length: 51 }, () => ({ name: "a", value: "b" })),
  ])("ignores malformed or oversized stored parameters %j", (raw) =>
    expect(parseNetworkOfferParameters(raw)).toEqual([]),
  );
  it("keeps valid immutable rows and rejects dangerous keys and corrupt rows", () => {
    const row = Object.freeze({ name: " tid ", value: "{SUBID}" });
    expect(
      parseNetworkOfferParameters(
        Object.freeze([
          row,
          null,
          [],
          { name: "", value: "" },
          { name: "a", value: 2 },
          { name: "a".repeat(101), value: "" },
          { name: "big", value: "x".repeat(2049) },
          ...["subid", "CLICK_ID", "token", "__proto__", "constructor", "prototype"].map((name) => ({
            name,
            value: "forged",
          })),
        ]),
      ),
    ).toEqual([{ name: "tid", value: "{SUBID}" }]);
    expect(row.name).toBe(" tid ");
  });
  it("expands supported macros once, preserves unknown macros and existing URL attribution", () => {
    const params = networkOfferOutboundParams(
      JSON.stringify([
        { name: "tid", value: "{CLICK_ID}" },
        { name: "value", value: "{keyword}/{unknown}" },
        { name: "missing", value: "{source}" },
        { name: "offer", value: "{offer_id}" },
      ]),
      "signed-token",
      { click_id: "forged", subid: "forged", keyword: "a&b 中文/#", source: undefined, offer_id: "5" },
    );
    const url = new URL(
      buildOfferRedirectUrl("https://offer.example/path?keep=a%26b#section", "signed-token", "subid", params),
    );
    expect(url.searchParams.get("tid")).toBe("signed-token");
    expect(url.searchParams.get("subid")).toBe("signed-token");
    expect(url.searchParams.get("value")).toBe("a&b 中文/#/{unknown}");
    expect(url.searchParams.get("offer")).toBe("5");
    expect(url.searchParams.get("keep")).toBe("a&b");
    expect(url.hash).toBe("#section");
  });
});
