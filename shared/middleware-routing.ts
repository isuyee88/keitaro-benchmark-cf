/**
 * @module shared/middleware-routing
 * Zod schemas and parser for edge middleware routing rules.
 */
/**
 * shared/middleware-routing.ts —— 重定向中间件「Flow 条件过滤 + A/B 权重分发」共享契约。
 *
 * 复用现有 Flow 过滤规则（parseFlowFilters / evaluateFlowFilters）：
 * - 每条规则包含：id、名称、启用状态、过滤条件（FlowFilters JSON 字符串）、A/B 变体池；
 * - 命中规则时，基于确定性 FNV-1a 哈希（seed = clickId/subid 或访客指纹）按权重选择变体形态：
 *   - hosted_jump：默认 no-referrer JS+Meta 中间页（MaxConv 原生形态）
 *   - redirect_302：目标校验通过后直接 302 跳转（0-RTT）
 *   - landing_page：渲染中间着陆页（内联 html 或关联 landingId），安全注入 {target} CTA
 *   - action：show_404 / do_nothing / show_html / show_text（审核/Bot 流量兜底）
 */
import { z } from "zod";
import { parseFlowFilters } from "./flow-filters";
import { FLOW_ACTION_TYPES } from "./flow-schema";

/** Supported execution modes for middleware routing variants. */
export const MIDDLEWARE_VARIANT_MODES = ["hosted_jump", "redirect_302", "landing_page", "action"] as const;
/** Union of middleware routing variant mode strings. */
export type MiddlewareVariantMode = (typeof MIDDLEWARE_VARIANT_MODES)[number];

/** Zod schema for an individual middleware routing variant. */
export const middlewareVariantSchema = z.object({
  id: z.string().min(1).max(64).default("v1"),
  name: z.string().trim().max(100).default("Variant"),
  weight: z.number().int().min(0).max(10000).default(100),
  mode: z.enum(MIDDLEWARE_VARIANT_MODES).default("hosted_jump"),
  landingId: z.string().trim().max(64).nullable().default(null),
  html: z.string().max(524_288).nullable().default(null),
  actionType: z.enum(FLOW_ACTION_TYPES).nullable().default(null),
  actionPayload: z.string().max(65_536).nullable().default(null),
});

/** Zod schema for a conditional middleware routing rule. */
export const middlewareRoutingRuleSchema = z.object({
  id: z.string().min(1).max(64).default("r1"),
  name: z.string().trim().max(120).default("Rule"),
  enabled: z.boolean().default(true),
  filters: z
    .string()
    .max(32_768)
    .default("")
    .refine((v) => v === "" || parseFlowFilters(v).ok, "Invalid flow filters"),
  variants: z.array(middlewareVariantSchema).min(1).max(20),
});

/** Zod schema for an array of up to 30 middleware routing rules. */
export const middlewareRoutingRulesSchema = z.array(middlewareRoutingRuleSchema).max(30);

/** Inferred middleware routing variant configuration. */
export type MiddlewareVariant = z.infer<typeof middlewareVariantSchema>;
/** Inferred conditional middleware routing rule. */
export type MiddlewareRoutingRule = z.infer<typeof middlewareRoutingRuleSchema>;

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
  const parsed = middlewareRoutingRulesSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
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
