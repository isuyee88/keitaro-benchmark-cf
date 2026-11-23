import { describe, it, expect } from "vitest";
import {
  OUTBOUND_MACRO_KEYS,
  outboundMacroGroups,
  OUTBOUND_CHANNELS,
  outboundChannelMapping,
  outboundChannelMacros,
  renderOutboundChannelTrackingLink,
  renderOutboundTrackingLink,
  validateOutboundMacros,
} from "./outbound-macros";

describe("outbound macro catalog", () => {
  it("exposes the Keitaro-parity canonical macro set", () => {
    expect(OUTBOUND_MACRO_KEYS).toContain("keyword");
    expect(OUTBOUND_MACRO_KEYS).toContain("cost");
    expect(OUTBOUND_MACRO_KEYS).toContain("currency");
    expect(OUTBOUND_MACRO_KEYS).toContain("external_id");
    expect(OUTBOUND_MACRO_KEYS).toContain("creative_id");
    expect(OUTBOUND_MACRO_KEYS).toContain("ad_campaign_id");
    expect(OUTBOUND_MACRO_KEYS).toContain("source");
    expect(OUTBOUND_MACRO_KEYS).toContain("sub_id_1");
    expect(OUTBOUND_MACRO_KEYS).toContain("sub_id_10");
    expect(OUTBOUND_MACRO_KEYS).not.toContain("sub_id_11");
    expect(OUTBOUND_MACRO_KEYS).toHaveLength(17);
  });

  it("groups base params separately from the Sub ID block", () => {
    const { base, subIds } = outboundMacroGroups();
    expect(base).toEqual(["keyword", "cost", "currency", "external_id", "creative_id", "ad_campaign_id", "source"]);
    expect(subIds).toHaveLength(10);
    expect(subIds[0]).toBe("sub_id_1");
    expect(subIds[9]).toBe("sub_id_10");
  });
});

describe("channel-specific outbound mappings", () => {
  it("uses canonical query keys for supported channels", () => {
    expect(outboundChannelMapping("generic")).toEqual({});
    expect(outboundChannelMapping("propellerads")).toEqual({ external_id: "{clickid}", sub_id_1: "{subid}" });
    expect(outboundChannelMapping("facebook")).toEqual({ external_id: "{{ad.id}}", sub_id_1: "{{site_source_name}}" });
    expect(outboundChannelMapping("google")).toEqual({ external_id: "{gclid}", sub_id_1: "{campaignid}" });
    expect(outboundChannelMacros("generic")).toEqual([]);
    expect(Object.keys(OUTBOUND_CHANNELS)).toEqual(["generic", "propellerads", "facebook", "google"]);
    expect(
      renderOutboundChannelTrackingLink("https://track.test/c/t?keyword={keyword}#offer", "propellerads", [
        "keyword",
        "sub_id_1",
      ]),
    ).toBe("https://track.test/c/t?keyword={keyword}&external_id={clickid}&sub_id_1={subid}#offer");
    expect(
      renderOutboundChannelTrackingLink("https://track.test/c/t?external_id=custom#offer", "google", [
        "external_id",
        "sub_id_1",
      ]),
    ).toBe("https://track.test/c/t?external_id=custom&sub_id_1={campaignid}#offer");
    expect(renderOutboundChannelTrackingLink("https://track.test/c/t?keep=1#offer#details", "generic", [])).toBe(
      "https://track.test/c/t?keep=1#offer#details",
    );
  });
});

describe("validateOutboundMacros", () => {
  it("accepts an ordered canonical selection", () => {
    expect(validateOutboundMacros(["keyword", "sub_id_2"])).toEqual({
      ok: true,
      macros: ["keyword", "sub_id_2"],
    });
  });

  it("treats null as an empty selection", () => {
    expect(validateOutboundMacros(null)).toEqual({ ok: true, macros: [] });
  });

  it.each(["keyword:", "TYPO", 5, {}])("rejects an unknown macro entry: %O", (bad) => {
    expect(validateOutboundMacros([bad]).ok).toBe(false);
  });

  it("rejects duplicate macros and oversized lists", () => {
    expect(validateOutboundMacros(["keyword", "keyword"]).ok).toBe(false);
    expect(validateOutboundMacros(Array.from({ length: 38 }, (_, i) => `sub_id_${(i % 30) + 1}`)).ok).toBe(false);
  });
});

describe("renderOutboundTrackingLink", () => {
  it("keeps the base URL when no macros are selected", () => {
    expect(renderOutboundTrackingLink("https://tracker.example/c/41", [])).toBe("https://tracker.example/c/41");
  });

  it("appends selected macros as literal {macro} placeholders", () => {
    expect(renderOutboundTrackingLink("https://tracker.example/c/41", ["keyword", "sub_id_1"])).toBe(
      "https://tracker.example/c/41?keyword={keyword}&sub_id_1={sub_id_1}",
    );
  });

  it("does not URL-encode the braces a traffic source expands", () => {
    const link = renderOutboundTrackingLink("https://tracker.example/c/41", ["cost"]);
    expect(link).toContain("cost={cost}");
    expect(link).not.toContain("%7B");
  });

  it("appends with & when the base URL already has a query", () => {
    expect(renderOutboundTrackingLink("https://tracker.example/c/41?se=1", ["keyword"])).toBe(
      "https://tracker.example/c/41?se=1&keyword={keyword}",
    );
  });

  it("places macros before the fragment and preserves existing query values", () => {
    expect(renderOutboundTrackingLink("https://tracker.example/c/41?cost=2#offer", ["cost", "keyword"])).toBe(
      "https://tracker.example/c/41?cost=2&keyword={keyword}#offer",
    );
  });

  it("validates all selected macros before removing reserved channel keys", () => {
    expect(() =>
      renderOutboundChannelTrackingLink("https://tracker.example/c/41", "google", ["external_id", "external_id"]),
    ).toThrow();
    expect(() =>
      renderOutboundChannelTrackingLink("https://tracker.example/c/41?TYPO=1", "generic", ["TYPO"]),
    ).toThrow();
  });
});
