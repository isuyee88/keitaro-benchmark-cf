/**
 * Zero-Zod runtime Smart Form config contracts, defaults, and prop normalizer (#1686).
 *
 * @module shared/smart-form-runtime
 */

import {
  allPresent,
  isPlainObject,
  readBoolField,
  readEnumField,
  readIntField,
  readRequiredEnum,
  readRequiredStr,
  readStrField,
  readTypedArray,
} from "./runtime-parse-helpers";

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

export interface SmartFormField {
  id: string;
  name: string;
  label: string;
  type: SmartFormFieldType;
  required: boolean;
  placeholder: string;
  defaultValue?: string | number | boolean;
  options: string[];
  formula: string;
  format: "number" | "currency" | "percent";
  prefix: string;
  suffix: string;
  decimals: number;
}

export interface SmartFormStep {
  id: string;
  title: string;
  description: string;
  fields: SmartFormField[];
}

export interface SmartFormConditionClause {
  field: string;
  operator: SmartFormOperator;
  value?: string | number | boolean | string[];
}

export interface SmartFormConditionRule {
  id: string;
  match: "all" | "any";
  when: SmartFormConditionClause[];
  action: SmartFormRuleAction;
  targetId: string;
  sourceStepId?: string;
}

export interface SmartFormConfig {
  title: string;
  subtitle: string;
  submitLabel: string;
  submitActionUrl: string;
  showProgressBar: boolean;
  steps: SmartFormStep[];
  rules: SmartFormConditionRule[];
}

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

const FIELD_TYPE_SET: ReadonlySet<string> = new Set(SMART_FORM_FIELD_TYPES);
const OPERATOR_SET: ReadonlySet<string> = new Set(SMART_FORM_OPERATORS);
const ACTION_SET: ReadonlySet<string> = new Set(SMART_FORM_RULE_ACTIONS);
const FORMAT_SET: ReadonlySet<string> = new Set(["number", "currency", "percent"]);
const MATCH_SET: ReadonlySet<string> = new Set(["all", "any"]);
const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function isPrimitiveValue(v: unknown): v is string | number | boolean {
  return typeof v === "string" || (typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean";
}

function parseField(raw: unknown): SmartFormField | null {
  if (!isPlainObject(raw)) return null;
  if (raw.defaultValue !== undefined && !isPrimitiveValue(raw.defaultValue)) return null;
  const field = {
    id: readRequiredStr(raw.id, 1, 64),
    name: readRequiredStr(raw.name, 1, 64),
    label: readRequiredStr(raw.label, 1, 160),
    type: readEnumField<SmartFormFieldType>(raw.type, FIELD_TYPE_SET, "text"),
    required: readBoolField(raw.required, false),
    placeholder: readStrField(raw.placeholder, "", 200),
    options: readTypedArray(raw.options, 0, 30, (item) => readRequiredStr(item, 1, 120)),
    formula: readStrField(raw.formula, "", 512),
    format: readEnumField<"number" | "currency" | "percent">(raw.format, FORMAT_SET, "number"),
    prefix: readStrField(raw.prefix, "", 16),
    suffix: readStrField(raw.suffix, "", 16),
    decimals: readIntField(raw.decimals, 2, 0, 4),
  };
  if (!allPresent(Object.values(field)) || !IDENT_RE.test(field.name!)) return null;
  return {
    ...(field as SmartFormField),
    ...(raw.defaultValue !== undefined ? { defaultValue: raw.defaultValue } : {}),
  };
}

function parseStep(raw: unknown): SmartFormStep | null {
  if (!isPlainObject(raw)) return null;
  const step = {
    id: readRequiredStr(raw.id, 1, 64),
    title: readRequiredStr(raw.title, 1, 120),
    description: readStrField(raw.description, "", 300),
    fields: readTypedArray(raw.fields, 1, 30, parseField, false),
  };
  return allPresent(Object.values(step)) ? (step as SmartFormStep) : null;
}

function parseClause(raw: unknown): SmartFormConditionClause | null {
  if (!isPlainObject(raw)) return null;
  const field = readRequiredStr(raw.field, 1, 64);
  const operator = readRequiredEnum<SmartFormOperator>(raw.operator, OPERATOR_SET);
  if (!field || !operator) return null;
  const val = raw.value;
  if (val !== undefined && !isPrimitiveValue(val) && !(Array.isArray(val) && val.every((x) => typeof x === "string"))) {
    return null;
  }
  return { field, operator, ...(val !== undefined ? { value: val as SmartFormConditionClause["value"] } : {}) };
}

function parseRule(raw: unknown): SmartFormConditionRule | null {
  if (!isPlainObject(raw)) return null;
  const sourceStepId = raw.sourceStepId === undefined ? undefined : readRequiredStr(raw.sourceStepId, 0, 64);
  const rule = {
    id: readRequiredStr(raw.id, 1, 64),
    match: readEnumField<"all" | "any">(raw.match, MATCH_SET, "all"),
    when: readTypedArray(raw.when, 1, 10, parseClause, false),
    action: readRequiredEnum<SmartFormRuleAction>(raw.action, ACTION_SET),
    targetId: readRequiredStr(raw.targetId, 1, 64),
  };
  if (!allPresent(Object.values(rule)) || sourceStepId === null) return null;
  return { ...(rule as SmartFormConditionRule), ...(sourceStepId !== undefined ? { sourceStepId } : {}) };
}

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

function parseSmartFormConfig(raw: Record<string, unknown>): SmartFormConfig | null {
  const cfg = {
    title: readStrField(raw.title, "Smart Quote & Qualification Form", 160),
    subtitle: readStrField(raw.subtitle, "Answer a few quick questions to see your illustrative estimate.", 300),
    submitLabel: readStrField(raw.submitLabel, "Get My Estimate", 60, 1),
    submitActionUrl: readStrField(raw.submitActionUrl, "{target}", 1000),
    showProgressBar: readBoolField(raw.showProgressBar, true),
    steps: readTypedArray(raw.steps, 1, 12, parseStep, false),
    rules: readTypedArray(raw.rules, 0, 40, parseRule),
  };
  return allPresent(Object.values(cfg)) ? (cfg as SmartFormConfig) : null;
}

export function normalizeSmartFormProps(props: Record<string, unknown>): SmartFormConfig {
  const stepsCandidate = parseJsonOrValue(props.stepsJson ?? props.steps);
  const rulesCandidate = parseJsonOrValue(props.rulesJson ?? props.rules);
  const parsed = parseSmartFormConfig({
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
  return parsed ?? DEFAULT_SMART_FORM_CONFIG;
}
