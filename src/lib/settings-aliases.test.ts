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

// Q1.1/#947/#942：报表时区服务端 IANA 校验。
describe("reportTimezone server-side IANA validation", () => {
  it("accepts a valid IANA zone", () => {
    const parsed = mainSettingsSchema.parse({ reportTimezone: "America/New_York", aliases: {} });
    expect(parsed.reportTimezone).toBe("America/New_York");
  });

  it("rejects an invalid IANA zone at write", () => {
    expect(() => mainSettingsSchema.parse({ reportTimezone: "Mars/Olympus", aliases: {} })).toThrow();
  });

  it("defaults to Asia/Shanghai when absent", () => {
    const parsed = mainSettingsSchema.parse({ aliases: {} });
    expect(parsed.reportTimezone).toBe("Asia/Shanghai");
  });
});
