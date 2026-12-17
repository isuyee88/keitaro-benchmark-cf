/**
 * @module shared/landing-routing
 * Zod schemas and parser for campaign/landing routing rules.
 */
/**
 * shared/landing-routing.ts —— 着陆页内置「条件分流规则 + A/B Test 变体池」共享契约。
 *
 * 复用现有 Flow 过滤规则（parseFlowFilters / evaluateFlowFilters）：
 * - 每条规则包含：名称、启用状态、过滤条件（FlowFilters JSON 字符串）、A/B 变体列表（每项含权重与交付内容）；
 * - 命中规则时，按权重在变体池中选择其一交付（展示 A 页 / B 页、Preload 预加载、跳转不同 URL、执行 show_404 / do_nothing / show_html / show_text）；
 * - 未命中任何规则时，回落着陆页自身默认配置。
 */
import { z } from "zod";
import { parseFlowFilters } from "./flow-filters";
import { FLOW_ACTION_TYPES } from "./flow-schema";

/** Supported landing variant delivery types. */
export const LANDING_VARIANT_TYPES = ["local", "redirect", "action", "preload"] as const;
/** Supported redirect mechanisms for landing routing variants. */
export const LANDING_REDIRECT_TYPES = ["302", "meta", "js", "double_meta", "without_referrer", "middleware"] as const;

/** Zod schema for an individual landing routing variant. */
export const landingVariantSchema = z.object({
  id: z.string().min(1).max(64).default("v1"),
  name: z.string().trim().max(100).default("Variant"),
  weight: z.number().int().min(0).max(10000).default(100),
  type: z.enum(LANDING_VARIANT_TYPES).default("local"),
  html: z.string().max(524_288).nullable().default(null),
  url: z.string().max(4096).nullable().default(null),
  redirect_type: z.enum(LANDING_REDIRECT_TYPES).default("302"),
  action_type: z.enum(FLOW_ACTION_TYPES).nullable().default(null),
  action_payload: z.string().max(65_536).nullable().default(null),
  offer_id: z.string().max(64).nullable().optional(),
  hide_referer: z.boolean().optional(),
});

/** Zod schema for a single conditional landing routing rule. */
export const landingRoutingRuleSchema = z.object({
  id: z.string().min(1).max(64).default("r1"),
  name: z.string().trim().max(120).default("Rule"),
  enabled: z.boolean().default(true),
  filters: z
    .string()
    .max(32_768)
    .default("")
    .refine((v) => v === "" || parseFlowFilters(v).ok, "Invalid flow filters"),
  variants: z.array(landingVariantSchema).min(1).max(20),
});

/** Zod schema for an array of up to 30 landing routing rules. */
export const landingRoutingRulesSchema = z.array(landingRoutingRuleSchema).max(30);

/** Inferred landing routing variant configuration. */
export type LandingVariant = z.infer<typeof landingVariantSchema>;
/** Inferred conditional landing routing rule. */
export type LandingRoutingRule = z.infer<typeof landingRoutingRuleSchema>;

/**
 * Parses raw input into validated `LandingRoutingRule[]`, returning `[]` if invalid.
 * @param raw - Unknown JSON/array input.
 * @returns Validated routing rules array.
 */
export function parseLandingRoutingRules(raw: unknown): LandingRoutingRule[] {
  if (raw == null || raw === "") return [];
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  const parsed = landingRoutingRulesSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

/** FNV-1a 32-bit 哈希归一化到 [0, 1)，用于访客维度确定性 A/B 分流。 */
export function fnv1aUnitHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x100000000;
}

/** 按权重选取 A/B 变体；`rand` 默认取 Math.random()，单测或确定性分流可注入固定值 [0, 1)。 */
export function pickWeightedVariant(variants: readonly LandingVariant[], rand = Math.random()): LandingVariant | null {
  const active = variants.filter((v) => v.weight > 0);
  if (!active.length) return null;
  const total = active.reduce((sum, v) => sum + v.weight, 0);
  if (total <= 0) return null;
  const clamped = Math.min(0.999999999, Math.max(0, rand));
  let remaining = clamped * total;
  for (const variant of active) {
    remaining -= variant.weight;
    if (remaining < 0) return variant;
  }
  return active[active.length - 1] ?? null;
}
