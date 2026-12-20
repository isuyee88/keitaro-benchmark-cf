/**
 * @module shared/middleware-routing
 * Zero-dependency types, parser, and deterministic A/B picker for edge middleware routing rules.
 */
import { parseFlowFilters } from "./flow-filters";
import { FLOW_ACTION_TYPES, type FlowActionType } from "./flow-schema";

/** Supported execution modes for middleware routing variants. */
export const MIDDLEWARE_VARIANT_MODES = ["hosted_jump", "redirect_302", "landing_page", "action"] as const;
/** Union of middleware routing variant mode strings. */
export type MiddlewareVariantMode = (typeof MIDDLEWARE_VARIANT_MODES)[number];

/** Individual middleware routing variant configuration. */
export interface MiddlewareVariant {
  id: string;
  name: string;
  weight: number;
  mode: MiddlewareVariantMode;
  landingId: string | null;
  html: string | null;
  actionType: FlowActionType | null;
  actionPayload: string | null;
}

/** Conditional middleware routing rule configuration. */
export interface MiddlewareRoutingRule {
  id: string;
  name: string;
  enabled: boolean;
  filters: string;
  variants: MiddlewareVariant[];
}

const MODE_SET = new Set<string>(MIDDLEWARE_VARIANT_MODES);
const ACTION_SET = new Set<string>(FLOW_ACTION_TYPES);

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function readNullableStr(raw: unknown, maxLen: number, trim = false): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return undefined;
  const val = trim ? raw.trim() : raw;
  return val.length <= maxLen ? val : undefined;
}

function readNullableAction(raw: unknown): FlowActionType | null | undefined {
  if (raw === undefined || raw === null) return null;
  return typeof raw === "string" && ACTION_SET.has(raw) ? (raw as FlowActionType) : undefined;
}

function readDefaultStr(raw: unknown, fallback: string, minLen: number, maxLen: number, trim = false): string | null {
  if (raw === undefined) return fallback;
  if (typeof raw !== "string") return null;
  const val = trim ? raw.trim() : raw;
  return val.length >= minLen && val.length <= maxLen ? val : null;
}

const isValidWeight = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 10000;
const isValidMode = (v: unknown): v is MiddlewareVariantMode => typeof v === "string" && MODE_SET.has(v);

function parseVariant(raw: unknown): MiddlewareVariant | null {
  if (!isRecord(raw)) return null;
  const id = readDefaultStr(raw.id, "v1", 1, 64);
  const name = readDefaultStr(raw.name, "Variant", 0, 100, true);
  const weight = raw.weight === undefined ? 100 : raw.weight;
  const mode = raw.mode === undefined ? "hosted_jump" : raw.mode;
  const landingId = readNullableStr(raw.landingId, 64, true);
  const html = readNullableStr(raw.html, 524_288);
  const actionType = readNullableAction(raw.actionType);
  const actionPayload = readNullableStr(raw.actionPayload, 65_536);
  if (id === null || name === null || !isValidWeight(weight) || !isValidMode(mode)) return null;
  if ([landingId, html, actionType, actionPayload].includes(undefined)) return null;
  return {
    id,
    name,
    weight,
    mode,
    landingId: landingId as string | null,
    html: html as string | null,
    actionType: actionType as FlowActionType | null,
    actionPayload: actionPayload as string | null,
  };
}

function parseVariantList(raw: unknown): MiddlewareVariant[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) return null;
  const variants: MiddlewareVariant[] = [];
  for (const item of raw) {
    const parsed = parseVariant(item);
    if (!parsed) return null;
    variants.push(parsed);
  }
  return variants;
}

function parseRule(raw: unknown): MiddlewareRoutingRule | null {
  if (!isRecord(raw)) return null;
  const id = readDefaultStr(raw.id, "r1", 1, 64);
  const name = readDefaultStr(raw.name, "Rule", 0, 120, true);
  const enabled = raw.enabled === undefined ? true : raw.enabled;
  const filters = readDefaultStr(raw.filters, "", 0, 32_768);
  if (id === null || name === null || typeof enabled !== "boolean" || filters === null) return null;
  if (filters !== "" && !parseFlowFilters(filters).ok) return null;
  const variants = parseVariantList(raw.variants);
  return variants ? { id, name, enabled, filters, variants } : null;
}

/**
 * Parses raw input into validated `MiddlewareRoutingRule[]`, returning `[]` if invalid.
 * @param raw - Unknown JSON/array input.
 * @returns Validated middleware routing rules.
 */
export function parseMiddlewareRoutingRules(raw: unknown): MiddlewareRoutingRule[] {
  if (raw == null || raw === "") return [];
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value) || value.length > 30) return [];
  const rules: MiddlewareRoutingRule[] = [];
  for (const item of value) {
    const parsed = parseRule(item);
    if (!parsed) return [];
    rules.push(parsed);
  }
  return rules;
}

/** FNV-1a 32 位哈希：用于无状态、可复现的确定性 A/B 变体分桶。 */
export function hashSeed32(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 按权重与确定性种子选取 A/B 变体；全 0 权重或空列表返回 null。 */
export function pickDeterministicMiddlewareVariant(
  variants: readonly MiddlewareVariant[],
  seed: string,
): MiddlewareVariant | null {
  const active = variants.filter((v) => v.weight > 0);
  if (!active.length) return null;
  const total = active.reduce((sum, v) => sum + v.weight, 0);
  if (total <= 0) return null;
  if (!seed) return active[0] ?? null;
  let remaining = hashSeed32(seed) % total;
  for (const variant of active) {
    if (remaining < variant.weight) return variant;
    remaining -= variant.weight;
  }
  return active[active.length - 1] ?? null;
}
