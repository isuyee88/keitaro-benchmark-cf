import { describe, expect, it } from "vitest";
import { FILTER_FIELDS, parseFilterRules } from "../../shared/table-filters";

describe("original visitor conversion filter capabilities", () => {
  it("accepts supported visitor and five distinct business slots while excluding ambiguous missing tests", () => {
    for (const field of [
      "subId1",
      "subId2",
      "subId3",
      "subId4",
      "subId5",
      "asn",
      "city",
      "colo",
      "tlsVersion",
      "xRequestedWith",
      "userAgent",
    ]) {
      const rule = { field, operator: "EQUALS", values: ["sample"] };
      expect(parseFilterRules(JSON.stringify([rule]), "conversions")).toEqual([rule]);
      expect(() =>
        parseFilterRules(JSON.stringify([{ field, operator: "IS_NOT_SET", values: [] }]), "conversions"),
      ).toThrow();
    }
    expect(FILTER_FIELDS.conversions.some((field) => field.key === "subId10")).toBe(false);
  });

  it("makes association status queryable instead of treating unknown network facts as negative matches", () => {
    const rules = [{ field: "contextState", operator: "EQUALS", values: ["pending"] }];
    expect(parseFilterRules(JSON.stringify(rules), "conversions")).toEqual(rules);
    expect(() => parseFilterRules(JSON.stringify([{ ...rules[0], values: ["invented"] }]), "conversions")).toThrow();
  });

  it("accepts a captured long user agent while keeping a bounded filter payload", () => {
    const userAgent = "Mozilla/5.0 " + "browser-version ".repeat(20);
    const rule = { field: "userAgent", operator: "EQUALS", values: [userAgent.trim()] };
    expect(parseFilterRules(JSON.stringify([rule]), "conversions")).toEqual([rule]);
    expect(() => parseFilterRules(JSON.stringify([{ ...rule, values: ["x".repeat(513)] }]), "conversions")).toThrow();
  });
});
