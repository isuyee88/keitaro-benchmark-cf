/**
 * @module shared/offer-metadata
 * Structured offer metadata Zod schemas (admin/web) + re-exported zero-Zod runtime helpers.
 */
import { z } from "zod";

export {
  emptyOfferMetadata,
  parseOfferMetadata,
  parseOfferProbeStatus,
  parseSpecsFromText,
  serializeOfferMetadata,
  type OfferMetadata,
  type OfferOnDeadLink,
  type OfferOutboundMode,
  type OfferProbeStatus,
  type OfferSpecItem,
} from "./offer-metadata-runtime";

/** Zod schema for offer outbound delivery mode (`direct` or `redirect_302`). */
export const offerOutboundModeSchema = z.enum(["direct", "redirect_302"]);

/** Zod schema for action taken when an offer link probe fails. */
export const offerOnDeadLinkSchema = z.enum(["pause_and_fallback", "alert_only", "ignore"]);

/** Zod schema for a structured key-value offer specification item. */
export const offerSpecItemSchema = z.object({
  key: z.string().trim().min(1).max(80),
  value: z.string().trim().min(1).max(500),
});

/** Zod schema for structured offer metadata stored alongside offers. */
export const offerMetadataSchema = z.object({
  productTitle: z.string().trim().max(200).optional(),
  price: z.string().trim().max(64).optional(),
  oldPrice: z.string().trim().max(64).optional(),
  couponCode: z.string().trim().max(64).optional(),
  rating: z.number().min(0).max(5).optional(),
  imageUrl: z.string().trim().max(2048).optional(),
  specs: z.array(offerSpecItemSchema).max(50).default([]),
  manualLockedFields: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
});

/** Zod schema for offer link health probe results. */
export const offerProbeStatusSchema = z.object({
  ok: z.boolean(),
  statusCode: z.number().int().min(0).max(999).nullable(),
  hopCount: z.number().int().min(0).max(32),
  domains: z.array(z.string().trim().min(1).max(255)).max(32),
  firstHopDomain: z.string().trim().min(1).max(255).nullable(),
  lastHopDomain: z.string().trim().min(1).max(255).nullable(),
  finalUrl: z.string().trim().max(2048).nullable(),
  error: z.string().trim().max(500).nullable().optional(),
  checkedAt: z.string().trim().min(1).max(64),
});
