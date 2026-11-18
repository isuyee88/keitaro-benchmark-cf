import { describe, expect, it } from "vitest";
import { ACTIVE_ALIAS_KEYS, ALIAS_KEYS, LEGACY_SUB_ALIAS_KEYS, preserveLegacyAliases } from "./settings";

describe("#276 aliases contract (ACTIVE 7+10 / LEGACY 11-30)", () => {
  it("splits 37 slots into ACTIVE 17 and LEGACY 20", () => {
    expect(ALIAS_KEYS.length).toBe(37);
    expect(ACTIVE_ALIAS_KEYS.length).toBe(17);
    expect(LEGACY_SUB_ALIAS_KEYS.length).toBe(20);
    expect(ACTIVE_ALIAS_KEYS).toContain("sub_id_10");
    expect(ACTIVE_ALIAS_KEYS).not.toContain("sub_id_11");
    expect(LEGACY_SUB_ALIAS_KEYS[0]).toBe("sub_id_11");
  });

  it("keeps previous LEGACY values when the client only submits ACTIVE aliases", () => {
    const parsed = { sub_id_1: "utm_content", sub_id_11: "" } as Record<string, string>;
    const merged = preserveLegacyAliases({ sub_id_11: "legacy-11", keyword: "k" }, undefined, parsed);
    expect(merged.sub_id_1).toBe("utm_content");
    expect(merged.sub_id_11).toBe("legacy-11");
    expect(merged.sub_id_20).toBe("");
  });

  it("lets an explicit LEGACY submission win over the previous value", () => {
    const merged = preserveLegacyAliases({ sub_id_12: "old" }, { sub_id_12: "new" }, { sub_id_12: "new" });
    expect(merged.sub_id_12).toBe("new");
  });

  it("defaults LEGACY to empty when there is no previous value", () => {
    const merged = preserveLegacyAliases(undefined, undefined, { sub_id_1: "a" });
    expect(merged.sub_id_11).toBe("");
    expect(merged.sub_id_30).toBe("");
  });
});
