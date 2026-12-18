/**
 * @module shared/smart-form-engine
 * Runtime evaluation engine for Multi-Step Wizard forms: calculated fields,
 * conditional field/step visibility, step branching, validation, and payload assembly (#1686).
 */
import { evaluateSmartFormula } from "./smart-form-formula";
import type {
  SmartFormConditionClause,
  SmartFormConditionRule,
  SmartFormConfig,
  SmartFormField,
  SmartFormOperator,
} from "./smart-form-schema";

export type SmartFormValues = Record<string, string | number | boolean>;

export function initialSmartFormValues(config: SmartFormConfig): SmartFormValues {
  const values: SmartFormValues = {};
  for (const step of config.steps) {
    for (const field of step.fields) {
      if (field.type === "calculated") continue;
      if (field.defaultValue !== undefined) values[field.name] = field.defaultValue;
      else if (field.type === "checkbox") values[field.name] = false;
      else values[field.name] = "";
    }
  }
  return values;
}

function toNumericMap(values: SmartFormValues): Record<string, number> {
  const nums: Record<string, number> = {};
  for (const [key, val] of Object.entries(values)) {
    if (typeof val === "number" && Number.isFinite(val)) nums[key] = val;
    else if (typeof val === "boolean") nums[key] = val ? 1 : 0;
    else if (typeof val === "string" && val.trim() !== "") {
      const parsed = Number(val.replace(/,/g, ""));
      if (Number.isFinite(parsed)) nums[key] = parsed;
    }
  }
  return nums;
}

export function formatCalculatedValue(field: SmartFormField, value: number): string {
  const decimals = field.decimals ?? 2;
  const fixed = Number.isFinite(value) ? value.toFixed(decimals) : "0";
  if (field.format === "currency") {
    const prefix = field.prefix || "$";
    const formatted = Number(fixed).toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    return prefix + formatted + (field.suffix || "");
  }
  if (field.format === "percent") {
    return (field.prefix || "") + fixed + (field.suffix || "%");
  }
  return (field.prefix || "") + fixed + (field.suffix || "");
}

export function evaluateCalculatedFields(
  config: SmartFormConfig,
  values: SmartFormValues,
): { calculatedValues: Record<string, number>; formattedValues: Record<string, string> } {
  const calcFields = config.steps.flatMap((s) => s.fields).filter((f) => f.type === "calculated");
  const numericVars = toNumericMap(values);
  const calculatedValues: Record<string, number> = {};
  const formattedValues: Record<string, string> = {};

  const passes = Math.min(4, Math.max(1, calcFields.length));
  for (let pass = 0; pass < passes; pass += 1) {
    for (const field of calcFields) {
      const res = evaluateSmartFormula(field.formula || "", numericVars);
      const num = res.ok ? res.value : 0;
      numericVars[field.name] = num;
      calculatedValues[field.name] = num;
    }
  }
  for (const field of calcFields) {
    formattedValues[field.name] = formatCalculatedValue(field, calculatedValues[field.name] ?? 0);
  }
  return { calculatedValues, formattedValues };
}

type ClauseCtx = { actual: unknown; actualStr: string; actualNum: number; expected: unknown; expectedStr: string };

const CLAUSE_MATCHERS: Record<SmartFormOperator, (c: ClauseCtx) => boolean> = {
  equals: (c) => c.actualStr.toLowerCase() === c.expectedStr.toLowerCase(),
  not_equals: (c) => c.actualStr.toLowerCase() !== c.expectedStr.toLowerCase(),
  gt: (c) => Number.isFinite(c.actualNum) && c.actualNum > Number(c.expected),
  gte: (c) => Number.isFinite(c.actualNum) && c.actualNum >= Number(c.expected),
  lt: (c) => Number.isFinite(c.actualNum) && c.actualNum < Number(c.expected),
  lte: (c) => Number.isFinite(c.actualNum) && c.actualNum <= Number(c.expected),
  contains: (c) => c.actualStr.toLowerCase().includes(c.expectedStr.toLowerCase()),
  in: (c) =>
    Array.isArray(c.expected) && c.expected.some((v) => String(v).trim().toLowerCase() === c.actualStr.toLowerCase()),
  is_empty: (c) => c.actualStr === "" || c.actual === false,
  not_empty: (c) => c.actualStr !== "" && c.actual !== false,
};

function matchClause(clause: SmartFormConditionClause, merged: SmartFormValues): boolean {
  const actual = merged[clause.field];
  const actualStr = actual === undefined || actual === null ? "" : String(actual).trim();
  const expected = clause.value;
  const expectedStr = expected === undefined || expected === null ? "" : String(expected).trim();
  return CLAUSE_MATCHERS[clause.operator]({
    actual,
    actualStr,
    actualNum: Number(actualStr),
    expected,
    expectedStr,
  });
}

function ruleMatches(rule: SmartFormConditionRule, merged: SmartFormValues): boolean {
  return rule.match === "any"
    ? rule.when.some((c) => matchClause(c, merged))
    : rule.when.every((c) => matchClause(c, merged));
}

export interface EvaluatedSmartFormState {
  mergedValues: SmartFormValues;
  calculatedValues: Record<string, number>;
  formattedValues: Record<string, string>;
  visibleFieldIds: Set<string>;
  visibleStepIds: string[];
}

export function evaluateSmartFormState(config: SmartFormConfig, values: SmartFormValues): EvaluatedSmartFormState {
  const { calculatedValues, formattedValues } = evaluateCalculatedFields(config, values);
  const mergedValues: SmartFormValues = { ...values, ...calculatedValues };
  const rules = config.rules ?? [];

  const fieldShowTargets = new Set(rules.filter((r) => r.action === "show_field").map((r) => r.targetId));
  const stepShowTargets = new Set(rules.filter((r) => r.action === "show_step").map((r) => r.targetId));

  const visibleFieldIds = new Set<string>();
  for (const step of config.steps) {
    for (const field of step.fields) {
      if (!fieldShowTargets.has(field.id)) visibleFieldIds.add(field.id);
    }
  }
  const visibleStepsSet = new Set<string>();
  for (const step of config.steps) {
    if (!stepShowTargets.has(step.id)) visibleStepsSet.add(step.id);
  }

  for (const rule of rules) {
    if (!ruleMatches(rule, mergedValues)) continue;
    if (rule.action === "show_field") visibleFieldIds.add(rule.targetId);
    else if (rule.action === "hide_field") visibleFieldIds.delete(rule.targetId);
    else if (rule.action === "show_step") visibleStepsSet.add(rule.targetId);
    else if (rule.action === "hide_step") visibleStepsSet.delete(rule.targetId);
  }

  const visibleStepIds = config.steps.map((s) => s.id).filter((id) => visibleStepsSet.has(id));
  if (visibleStepIds.length === 0 && config.steps.length > 0) {
    visibleStepIds.push(config.steps[0].id);
  }
  return { mergedValues, calculatedValues, formattedValues, visibleFieldIds, visibleStepIds };
}

export function resolveNextStepId(
  config: SmartFormConfig,
  currentStepId: string,
  state: EvaluatedSmartFormState,
): string | null {
  const currentIdx = state.visibleStepIds.indexOf(currentStepId);
  if (currentIdx === -1) return state.visibleStepIds[0] ?? null;

  for (const rule of config.rules ?? []) {
    if (rule.action !== "jump_step") continue;
    if (rule.sourceStepId && rule.sourceStepId !== currentStepId) continue;
    if (!ruleMatches(rule, state.mergedValues)) continue;
    const targetIdx = state.visibleStepIds.indexOf(rule.targetId);
    if (targetIdx > currentIdx) return rule.targetId;
  }
  return state.visibleStepIds[currentIdx + 1] ?? null;
}

function validateSingleField(field: SmartFormField, raw: string | number | boolean | undefined): string | null {
  const strVal = raw === undefined || raw === null ? "" : String(raw).trim();
  if (field.required && (strVal === "" || raw === false)) return field.label + " is required";
  if (!strVal) return null;
  if (field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(strVal)) return "Enter a valid email address";
  if (field.type === "number" && !Number.isFinite(Number(strVal))) return "Enter a valid number";
  return null;
}

export function validateSmartFormStep(
  config: SmartFormConfig,
  stepId: string,
  state: EvaluatedSmartFormState,
): Record<string, string> {
  const step = config.steps.find((s) => s.id === stepId);
  if (!step) return {};
  const errors: Record<string, string> = {};
  for (const field of step.fields) {
    if (field.type === "calculated" || !state.visibleFieldIds.has(field.id)) continue;
    const msg = validateSingleField(field, state.mergedValues[field.name]);
    if (msg) errors[field.name] = msg;
  }
  return errors;
}

export function buildSmartFormSubmissionPayload(
  config: SmartFormConfig,
  values: SmartFormValues,
): Record<string, string | number | boolean> {
  const state = evaluateSmartFormState(config, values);
  const payload: Record<string, string | number | boolean> = {};
  for (const step of config.steps) {
    if (!state.visibleStepIds.includes(step.id)) continue;
    for (const field of step.fields) {
      if (!state.visibleFieldIds.has(field.id)) continue;
      if (field.type === "calculated") {
        payload[field.name] = state.calculatedValues[field.name] ?? 0;
      } else if (state.mergedValues[field.name] !== undefined) {
        payload[field.name] = state.mergedValues[field.name];
      }
    }
  }
  return payload;
}
