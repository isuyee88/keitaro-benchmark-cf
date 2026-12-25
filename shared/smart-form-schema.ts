/**
 * @module shared/smart-form-schema
 * Zod schemas (admin/web) + re-exported zero-Zod runtime contracts and normalizer (#1686).
 */
import { z } from "zod";
import { SMART_FORM_FIELD_TYPES, SMART_FORM_OPERATORS, SMART_FORM_RULE_ACTIONS } from "./smart-form-runtime";

export {
  DEFAULT_SMART_FORM_CONFIG,
  SMART_FORM_FIELD_TYPES,
  SMART_FORM_OPERATORS,
  SMART_FORM_RULE_ACTIONS,
  normalizeSmartFormProps,
  type SmartFormConditionClause,
  type SmartFormConditionRule,
  type SmartFormConfig,
  type SmartFormField,
  type SmartFormFieldType,
  type SmartFormOperator,
  type SmartFormRuleAction,
  type SmartFormStep,
} from "./smart-form-runtime";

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

export const smartFormStepSchema = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).optional().default(""),
  fields: z.array(smartFormFieldSchema).min(1).max(30),
});

export const smartFormConditionClauseSchema = z.object({
  field: z.string().trim().min(1).max(64),
  operator: z.enum(SMART_FORM_OPERATORS),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
});

export const smartFormConditionRuleSchema = z.object({
  id: z.string().trim().min(1).max(64),
  match: z.enum(["all", "any"]).default("all"),
  when: z.array(smartFormConditionClauseSchema).min(1).max(10),
  action: z.enum(SMART_FORM_RULE_ACTIONS),
  targetId: z.string().trim().min(1).max(64),
  sourceStepId: z.string().trim().max(64).optional(),
});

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
