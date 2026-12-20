/**
 * @module shared/middleware-routing-schema
 * Admin-only Zod schemas for edge middleware routing rules (separated from `shared/middleware-routing.ts` to keep Worker A zero-zod).
 */
import { z } from "zod";
import { parseFlowFilters } from "./flow-filters";
import { FLOW_ACTION_TYPES } from "./flow-schema";
import { MIDDLEWARE_VARIANT_MODES } from "./middleware-routing";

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
