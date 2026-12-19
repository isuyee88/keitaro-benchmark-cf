// custom-metric-form.test.ts —— #1547：Custom metrics 弹窗字段提示与 Save 禁用一致。
import { describe, expect, it } from "vitest";

import { validateCustomMetricDraft } from "./custom-metric-form";

const valid = { name: "EPC", formula: "revenue / clicks", decimals: 2, highlighting: [] };

describe("validateCustomMetricDraft", () => {
  it("accepts a valid metric", () => {
    expect(validateCustomMetricDraft(valid)).toMatchObject({
      nameError: null,
      formulaError: null,
      decimalsError: null,
      highlightingError: null,
      canSave: true,
    });
  });

  it("shows field errors for empty name/formula instead of only disabling Save", () => {
    const empty = validateCustomMetricDraft({ ...valid, name: " ", formula: "" });
    expect(empty.nameError).toBeTruthy();
    expect(empty.formulaError).toBeTruthy();
    expect(empty.canSave).toBe(false);
  });

  it("reuses the shared formula whitelist error", () => {
    const bad = validateCustomMetricDraft({ ...valid, formula: "clicks; DROP TABLE offers" });
    expect(bad.formulaError).toContain("不支持的字符");
    expect(bad.canSave).toBe(false);
  });

  it("bounds decimals and name length like the server schema", () => {
    expect(validateCustomMetricDraft({ ...valid, decimals: 6 }).ok).toBe(true);
    expect(validateCustomMetricDraft({ ...valid, decimals: 0 }).ok).toBe(true);
    expect(validateCustomMetricDraft({ ...valid, decimals: 7 }).decimalsError).toBeTruthy();
    expect(validateCustomMetricDraft({ ...valid, decimals: -1 }).decimalsError).toBeTruthy();
    expect(validateCustomMetricDraft({ ...valid, decimals: 2.5 }).decimalsError).toBeTruthy();
    expect(validateCustomMetricDraft({ ...valid, name: "n".repeat(101) }).nameError).toBeTruthy();
  });

  it("rejects non-finite highlight thresholds and more than two rules", () => {
    expect(
      validateCustomMetricDraft({ ...valid, highlighting: [{ op: "<", threshold: Number.NaN, tone: "neg" }] }).canSave,
    ).toBe(false);
    expect(
      validateCustomMetricDraft({
        ...valid,
        highlighting: [
          { op: "<", threshold: 0, tone: "neg" },
          { op: ">", threshold: 1, tone: "pos" },
          { op: ">", threshold: 2, tone: "pos" },
        ],
      }).canSave,
    ).toBe(false);
  });
});
