import { describe, it, expect } from "vitest";
import {
  OUTBOUND_MACRO_KEYS,
  outboundMacroGroups,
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
    expect(OUTBOUND_MACRO_KEYS).toContain("sub_id_30");
    expect(OUTBOUND_MACRO_KEYS).toHaveLength(37);
  });

  it("groups base params separately from the Sub ID block", () => {
    const { base, subIds } = outboundMacroGroups();
    expect(base).toEqual(["keyword", "cost", "currency", "external_id", "creative_id", "ad_campaign_id", "source"]);
    expect(subIds).toHaveLength(30);
    expect(subIds[0]).toBe("sub_id_1");
    expect(subIds[29]).toBe("sub_id_30");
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
});
