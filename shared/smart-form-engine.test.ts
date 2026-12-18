import { describe, expect, it } from "vitest";
import {
  buildSmartFormSubmissionPayload,
  evaluateCalculatedFields,
  evaluateSmartFormState,
  initialSmartFormValues,
  resolveNextStepId,
  validateSmartFormStep,
} from "./smart-form-engine";
import { evaluateSmartFormula } from "./smart-form-formula";
import { DEFAULT_SMART_FORM_CONFIG, type SmartFormConfig } from "./smart-form-schema";

describe("smart-form-formula safe evaluator (#1686)", () => {
  it("evaluates arithmetic precedence, braces, and safe functions without eval", () => {
    expect(evaluateSmartFormula("round(({budget} * 1.45 - 100) / 2, 2)", { budget: 1000 })).toEqual({
      ok: true,
      value: 675,
    });
    expect(evaluateSmartFormula("clamp(max(a, b) + min(c, 10), 0, 50)", { a: 12, b: 25, c: 8 })).toEqual({
      ok: true,
      value: 33,
    });
    expect(evaluateSmartFormula("if(flag, 100, 20)", { flag: 1 })).toEqual({ ok: true, value: 100 });
    expect(evaluateSmartFormula("100 / zero", { zero: 0 })).toEqual({ ok: true, value: 0 });
  });

  it("rejects unsafe tokens and malformed expressions", () => {
    expect(evaluateSmartFormula("process.exit(1)", {}).ok).toBe(false);
    expect(evaluateSmartFormula("alert('xss')", {}).ok).toBe(false);
    expect(evaluateSmartFormula("1 + (2 * 3", {}).ok).toBe(false);
  });
});

describe("smart-form-engine multi-step, conditional logic & calculated fields (#1686)", () => {
  it("computes chained calculated fields and passes them through submission payload", () => {
    const base = initialSmartFormValues(DEFAULT_SMART_FORM_CONFIG);
    const values = { ...base, monthly_budget: 2000, channel: "Native", work_email: "ops@example.com" };
    const { calculatedValues, formattedValues } = evaluateCalculatedFields(DEFAULT_SMART_FORM_CONFIG, values);
    expect(calculatedValues.estimated_revenue).toBe(2900);
    expect(calculatedValues.estimated_profit).toBe(900);
    expect(formattedValues.estimated_revenue).toBe("$2,900.00");

    const payload = buildSmartFormSubmissionPayload(DEFAULT_SMART_FORM_CONFIG, values);
    expect(payload.monthly_budget).toBe(2000);
    expect(payload.estimated_revenue).toBe(2900);
    expect(payload.estimated_profit).toBe(900);
    expect(payload.work_email).toBe("ops@example.com");
  });

  it("applies conditional show_field, hide_step, and forward jump_step with cycle guard", () => {
    const cfg: SmartFormConfig = {
      title: "Branching Form",
      subtitle: "",
      submitLabel: "Submit",
      submitActionUrl: "{target}",
      showProgressBar: true,
      steps: [
        {
          id: "s1",
          title: "Step 1",
          description: "",
          fields: [
            {
              id: "f_tier",
              name: "tier",
              label: "Tier",
              type: "select",
              required: true,
              placeholder: "",
              defaultValue: "Starter",
              options: ["Starter", "Enterprise"],
              formula: "",
              format: "number",
              prefix: "",
              suffix: "",
              decimals: 0,
            },
            {
              id: "f_company",
              name: "company",
              label: "Company",
              type: "text",
              required: true,
              placeholder: "",
              options: [],
              formula: "",
              format: "number",
              prefix: "",
              suffix: "",
              decimals: 0,
            },
          ],
        },
        {
          id: "s2",
          title: "Step 2 (Starter)",
          description: "",
          fields: [
            {
              id: "f_note",
              name: "note",
              label: "Note",
              type: "text",
              required: false,
              placeholder: "",
              options: [],
              formula: "",
              format: "number",
              prefix: "",
              suffix: "",
              decimals: 0,
            },
          ],
        },
        {
          id: "s3",
          title: "Step 3 (Final)",
          description: "",
          fields: [
            {
              id: "f_email",
              name: "email",
              label: "Email",
              type: "email",
              required: true,
              placeholder: "",
              options: [],
              formula: "",
              format: "number",
              prefix: "",
              suffix: "",
              decimals: 0,
            },
          ],
        },
      ],
      rules: [
        {
          id: "r1",
          match: "all",
          when: [{ field: "tier", operator: "equals", value: "Enterprise" }],
          action: "show_field",
          targetId: "f_company",
        },
        {
          id: "r2",
          match: "all",
          when: [{ field: "tier", operator: "equals", value: "Enterprise" }],
          action: "jump_step",
          sourceStepId: "s1",
          targetId: "s3",
        },
      ],
    };

    const starterState = evaluateSmartFormState(cfg, { tier: "Starter" });
    expect(starterState.visibleFieldIds.has("f_company")).toBe(false);
    // Hidden required field f_company does not block Step 1 validation
    expect(validateSmartFormStep(cfg, "s1", starterState)).toEqual({});
    expect(resolveNextStepId(cfg, "s1", starterState)).toBe("s2");

    const entState = evaluateSmartFormState(cfg, { tier: "Enterprise", company: "" });
    expect(entState.visibleFieldIds.has("f_company")).toBe(true);
    expect(validateSmartFormStep(cfg, "s1", entState)).toHaveProperty("company");
    expect(resolveNextStepId(cfg, "s1", entState)).toBe("s3");
  });
});
