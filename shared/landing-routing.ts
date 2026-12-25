/**
 * @module shared/landing-routing
 * Zod schemas (admin/web) + re-exported zero-Zod runtime parser and A/B selector.
 */
import { z } from "zod";
import { parseFlowFilters } from "./flow-filters";
import { FLOW_ACTION_TYPES } from "./flow-schema";
import { LANDING_REDIRECT_TYPES, LANDING_VARIANT_TYPES } from "./landing-routing-runtime";

export {
  LANDING_REDIRECT_TYPES,
  LANDING_VARIANT_TYPES,
  fnv1aUnitHash,
  parseLandingRoutingRules,
  pickWeightedVariant,
  type LandingRedirectType,
  type LandingRoutingRule,
  type LandingVariant,
  type LandingVariantType,
} from "./landing-routing-runtime";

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
