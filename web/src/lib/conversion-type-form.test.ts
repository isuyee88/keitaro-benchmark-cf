// conversion-type-form.test.ts —— #1547：Conversion types 弹窗校验与 Save 禁用同源。
import { describe, expect, it } from "vitest";

import { parseConversionValues, validateConversionTypeDraft } from "./conversion-type-form";

describe("validateConversionTypeDraft", () => {
  it("parses comma separated values with trimming and drops empties", () => {
    expect(parseConversionValues(" sale , approved,, done ")).toEqual(["sale", "approved", "done"]);
  });

  it("reports visible errors instead of silently returning for empty name/values", () => {
    const emptyName = validateConversionTypeDraft({ name: "  ", valuesText: "sale" });
    expect(emptyName.nameError).toBeTruthy();
    expect(emptyName.canSave).toBe(false);

    // ",,," used to pass the old trim() check then silently do nothing on Save.
    const commas = validateConversionTypeDraft({ name: "Signup", valuesText: ",,," });
    expect(commas.valuesError).toBeTruthy();
    expect(commas.values).toEqual([]);
    expect(commas.canSave).toBe(false);
  });

  it("accepts a valid draft", () => {
    const out = validateConversionTypeDraft({ name: "Signup", valuesText: "signup, reg", trackingSnippet: "" });
    expect(out).toEqual({
      nameError: null,
      valuesError: null,
      snippetError: null,
      values: ["signup", "reg"],
      canSave: true,
    });
  });

  it("mirrors server limits for name, value count/length and snippet length", () => {
    expect(validateConversionTypeDraft({ name: "x".repeat(101), valuesText: "sale" }).nameError).toBeTruthy();
    expect(validateConversionTypeDraft({ name: "A", valuesText: "v".repeat(51) }).valuesError).toBeTruthy();
    const tooMany = Array.from({ length: 31 }, (_, i) => `v${i}`).join(",");
    expect(validateConversionTypeDraft({ name: "A", valuesText: tooMany }).valuesError).toBeTruthy();
    expect(
      validateConversionTypeDraft({ name: "A", valuesText: "sale", trackingSnippet: "x".repeat(4001) }).snippetError,
    ).toBeTruthy();
  });
});
