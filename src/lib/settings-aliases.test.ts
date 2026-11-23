import { describe, expect, it } from "vitest";
import { ACTIVE_ALIAS_KEYS, ALIAS_KEYS, mainSettingsSchema } from "./settings";

describe("aliases contract (7 shared + sub_id_1..10)", () => {
  it("exposes 17 slots and no sub_id_11+", () => {
    expect(ALIAS_KEYS.length).toBe(17);
    expect(ACTIVE_ALIAS_KEYS).toContain("sub_id_10");
    expect(ALIAS_KEYS.some((key) => /^sub_id_(1[1-9]|2d|30)$/.test(key))).toBe(false);
  });

  it("drops stored sub_id_11..30 aliases on read", () => {
    const parsed = mainSettingsSchema.parse({
      aliases: { sub_id_1: "utm_content", sub_id_11: "legacy", sub_id_30: "x" },
    });
    expect(parsed.aliases.sub_id_1).toBe("utm_content");
    expect(Object.keys(parsed.aliases)).not.toContain("sub_id_11");
    expect(Object.keys(parsed.aliases)).not.toContain("sub_id_30");
  });
});
