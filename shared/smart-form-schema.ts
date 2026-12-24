/**
 * @module shared/smart-form-schema
 * Zod schemas and TypeScript contracts for Multi-Step Wizard forms with
 * Conditional Logic and safe Calculated Fields (#1686).
 */
import { z } from "zod";

export const SMART_FORM_FIELD_TYPES = ["text", "number", "email", "select", "radio", "checkbox", "calculated"] as const;
export type SmartFormFieldType = (typeof SMART_FORM_FIELD_TYPES)[number];

export const SMART_FORM_OPERATORS = [
  "equals",
  "not_equals",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "in",
  "is_empty",
  "not_empty",
] as const;
export type SmartFormOperator = (typeof SMART_FORM_OPERATORS)[number];

export const SMART_FORM_RULE_ACTIONS = ["show_field", "hide_field", "show_step", "hide_step", "jump_step"] as const;
export type SmartFormRuleAction = (typeof SMART_FORM_RULE_ACTIONS)[number];

export const smartFormFieldSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "Field name must be a valid identifier"),
  label: z.string().trim().min(1).max(160),
  type: z.enum(SMART_FORM_FIELD_TYPES).default("text"),
  required: z.boolean().optional().default(false),
  placeholder: z.string().trim().max(200).optional().default(""),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
  options: z.array(z.string().trim().min(1).max(120)).max(30).optional().default([]),
  formula: z.string().trim().max(512).optional().default(""),
  format: z.enum(["number", "currency", "percent"]).optional().default("number"),
  prefix: z.string().trim().max(16).optional().default(""),
  suffix: z.string().trim().max(16).optional().default(""),
  decimals: z.number().int().min(0).max(4).optional().default(2),
});
export type SmartFormField = z.infer<typeof smartFormFieldSchema>;

export const smartFormStepSchema = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).optional().default(""),
  fields: z.array(smartFormFieldSchema).min(1).max(30),
});
export type SmartFormStep = z.infer<typeof smartFormStepSchema>;

export const smartFormConditionClauseSchema = z.object({
  field: z.string().trim().min(1).max(64),
  operator: z.enum(SMART_FORM_OPERATORS),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
});
export type SmartFormConditionClause = z.infer<typeof smartFormConditionClauseSchema>;

export const smartFormConditionRuleSchema = z.object({
  id: z.string().trim().min(1).max(64),
  match: z.enum(["all", "any"]).default("all"),
  when: z.array(smartFormConditionClauseSchema).min(1).max(10),
  action: z.enum(SMART_FORM_RULE_ACTIONS),
  targetId: z.string().trim().min(1).max(64),
  sourceStepId: z.string().trim().max(64).optional(),
});
export type SmartFormConditionRule = z.infer<typeof smartFormConditionRuleSchema>;

export const smartFormConfigSchema = z.object({
  title: z.string().trim().max(160).default("Smart Quote & Qualification Form"),
  subtitle: z
    .string()
    .trim()
    .max(300)
    .optional()
    .default("Answer a few quick questions to see your illustrative estimate."),
  submitLabel: z.string().trim().min(1).max(60).default("Get My Estimate"),
  submitActionUrl: z.string().trim().max(1000).optional().default("{target}"),
  showProgressBar: z.boolean().optional().default(true),
  steps: z.array(smartFormStepSchema).min(1).max(12),
  rules: z.array(smartFormConditionRuleSchema).max(40).optional().default([]),
});
export type SmartFormConfig = z.infer<typeof smartFormConfigSchema>;

export const DEFAULT_SMART_FORM_CONFIG: SmartFormConfig = {
  title: "Interactive Budget & ROI Estimator",
  subtitle: "Complete 2 quick steps to model an illustrative monthly scenario (estimates are not guaranteed outcomes).",
  submitLabel: "Request Custom Plan",
  submitActionUrl: "{target}",
  showProgressBar: true,
  steps: [
    {
      id: "step_budget",
      title: "Traffic & Budget",
      description: "Tell us about your monthly ad spend and primary traffic channel.",
      fields: [
        {
          id: "fld_budget",
          name: "monthly_budget",
          label: "Monthly Ad Spend (USD)",
          type: "number",
          required: true,
          placeholder: "5000",
          defaultValue: 5000,
          options: [],
          formula: "",
          format: "number",
          prefix: "",
          suffix: "",
          decimals: 0,
        },
        {
          id: "fld_channel",
          name: "channel",
          label: "Primary Traffic Source",
          type: "select",
          required: true,
          placeholder: "",
          defaultValue: "Native",
          options: ["Native", "Search", "Social", "Push"],
          formula: "",
          format: "number",
          prefix: "",
          suffix: "",
          decimals: 0,
        },
        {
          id: "fld_network",
          name: "native_network",
          label: "Preferred Native Network",
          type: "text",
          required: false,
          placeholder: "e.g. Taboola / Outbrain",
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
      id: "step_estimate",
      title: "Illustrative Estimate & Contact",
      description:
        "Illustrative figures based on benchmark assumptions only; actual results vary by market and creative.",
      fields: [
        {
          id: "fld_est_rev",
          name: "estimated_revenue",
          label: "Illustrative Monthly Revenue",
          type: "calculated",
          required: false,
          placeholder: "",
          options: [],
          formula: "round({monthly_budget} * 1.45, 2)",
          format: "currency",
          prefix: "$",
          suffix: "",
          decimals: 2,
        },
        {
          id: "fld_est_profit",
          name: "estimated_profit",
          label: "Illustrative Net Margin",
          type: "calculated",
          required: false,
          placeholder: "",
          options: [],
          formula: "round({estimated_revenue} - {monthly_budget}, 2)",
          format: "currency",
          prefix: "$",
          suffix: "",
          decimals: 2,
        },
        {
          id: "fld_email",
          name: "work_email",
          label: "Work Email",
          type: "email",
          required: true,
          placeholder: "you@company.com",
          options: [],
          formula: "",
          format: "number",
          prefix: "",
          suffix: "",
          decimals: 0,
        },
        {
          id: "fld_privacy_consent",
          name: "privacy_consent",
          label: "I agree to the Privacy Policy and consent to receive my custom plan by email.",
          type: "checkbox",
          required: true,
          placeholder: "",
          defaultValue: false,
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
      id: "rule_show_native_network",
      match: "all",
      when: [{ field: "channel", operator: "equals", value: "Native" }],
      action: "show_field",
      targetId: "fld_network",
    },
  ],
};

function parseJsonOrValue<T>(raw: unknown): T | undefined {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return undefined;
    }
  }
  return raw as T | undefined;
}

export function normalizeSmartFormProps(props: Record<string, unknown>): SmartFormConfig {
  const stepsCandidate = parseJsonOrValue(props.stepsJson ?? props.steps);
  const rulesCandidate = parseJsonOrValue(props.rulesJson ?? props.rules);
  const parsed = smartFormConfigSchema.safeParse({
    title: typeof props.title === "string" ? props.title : DEFAULT_SMART_FORM_CONFIG.title,
    subtitle: typeof props.subtitle === "string" ? props.subtitle : DEFAULT_SMART_FORM_CONFIG.subtitle,
    submitLabel: typeof props.submitLabel === "string" ? props.submitLabel : DEFAULT_SMART_FORM_CONFIG.submitLabel,
    submitActionUrl:
      typeof props.submitActionUrl === "string" ? props.submitActionUrl : DEFAULT_SMART_FORM_CONFIG.submitActionUrl,
    showProgressBar:
      typeof props.showProgressBar === "boolean" ? props.showProgressBar : DEFAULT_SMART_FORM_CONFIG.showProgressBar,
    steps:
      Array.isArray(stepsCandidate) && stepsCandidate.length > 0 ? stepsCandidate : DEFAULT_SMART_FORM_CONFIG.steps,
    rules: Array.isArray(rulesCandidate) ? rulesCandidate : DEFAULT_SMART_FORM_CONFIG.rules,
  });
  return parsed.success ? parsed.data : DEFAULT_SMART_FORM_CONFIG;
}
