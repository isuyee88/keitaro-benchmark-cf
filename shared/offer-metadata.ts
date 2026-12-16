/**
 * @module shared/offer-metadata
 * Structured offer metadata schemas, probe status contracts, and serialization helpers.
 */
import { z } from "zod";

/** Zod schema for offer outbound delivery mode (`direct` or `redirect_302`). */
export const offerOutboundModeSchema = z.enum(["direct", "redirect_302"]);
/** Offer outbound delivery mode. */
export type OfferOutboundMode = z.infer<typeof offerOutboundModeSchema>;

/** Zod schema for action taken when an offer link probe fails. */
export const offerOnDeadLinkSchema = z.enum(["pause_and_fallback", "alert_only", "ignore"]);
/** Dead-link remediation policy for an offer. */
export type OfferOnDeadLink = z.infer<typeof offerOnDeadLinkSchema>;

/** Zod schema for a structured key-value offer specification item. */
export const offerSpecItemSchema = z.object({
  key: z.string().trim().min(1).max(80),
  value: z.string().trim().min(1).max(500),
});
/** Structured offer specification key-value entry. */
export type OfferSpecItem = z.infer<typeof offerSpecItemSchema>;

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
/** Validated structured offer metadata object. */
export type OfferMetadata = z.infer<typeof offerMetadataSchema>;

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
/** Validated offer link health probe status. */
export type OfferProbeStatus = z.infer<typeof offerProbeStatusSchema>;

/**
 * Returns a default empty `OfferMetadata` object.
 * @returns Default offer metadata.
 */
export function emptyOfferMetadata(): OfferMetadata {
  return { specs: [] };
}

/**
 * Parses raw JSON string or object into `OfferMetadata`, falling back to defaults if invalid.
 * @param raw - Raw metadata value.
 * @returns Parsed `OfferMetadata`.
 */
export function parseOfferMetadata(raw: unknown): OfferMetadata {
  if (raw == null || raw === "") return emptyOfferMetadata();
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return emptyOfferMetadata();
    }
  }
  const parsed = offerMetadataSchema.safeParse(value);
  return parsed.success ? parsed.data : emptyOfferMetadata();
}

const STRING_META_KEYS = ["productTitle", "price", "oldPrice", "couponCode", "imageUrl"] as const;

/**
 * Serializes `OfferMetadata` to a JSON string, or `null` when empty/default.
 * @param meta - Offer metadata object.
 * @returns JSON string or `null`.
 */
export function serializeOfferMetadata(meta: OfferMetadata | null | undefined): string | null {
  if (!meta) return null;
  const parsed = offerMetadataSchema.safeParse(meta);
  if (!parsed.success) return null;
  const data = parsed.data;
  const cleaned: OfferMetadata = { specs: data.specs };
  let hasField = data.specs.length > 0;

  for (const key of STRING_META_KEYS) {
    const val = data[key];
    if (val) {
      cleaned[key] = val;
      hasField = true;
    }
  }
  if (data.rating !== undefined) {
    cleaned.rating = data.rating;
    hasField = true;
  }
  if (data.manualLockedFields?.length) {
    cleaned.manualLockedFields = data.manualLockedFields;
    hasField = true;
  }
  return hasField ? JSON.stringify(cleaned) : null;
}

/**
 * Parses raw probe status JSON or object into `OfferProbeStatus`, or `null` if invalid.
 * @param raw - Raw probe status value.
 * @returns Parsed `OfferProbeStatus` or `null`.
 */
export function parseOfferProbeStatus(raw: unknown): OfferProbeStatus | null {
  if (raw == null || raw === "") return null;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const parsed = offerProbeStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * 从粘贴文本解析电商规格 KV（支持 `Key: Value`、`Key：Value`、`Key\tValue`、`Key = Value`）。
 */
export function parseSpecsFromText(rawText: string): OfferSpecItem[] {
  if (!rawText || typeof rawText !== "string") return [];
  const items: OfferSpecItem[] = [];
  const seen = new Set<string>();
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let key = "";
    let value = "";
    if (line.includes("\t")) {
      const idx = line.indexOf("\t");
      key = line.slice(0, idx).trim();
      value = line.slice(idx + 1).trim();
    } else {
      const match = /^([^:：=]+?)\s*[:：=]\s*(.+)$/.exec(line);
      if (match) {
        key = match[1].trim();
        value = match[2].trim();
      }
    }
    if (!key || !value) continue;
    const truncatedKey = key.slice(0, 80);
    const truncatedVal = value.slice(0, 500);
    const dedup = truncatedKey.toLowerCase();
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    items.push({ key: truncatedKey, value: truncatedVal });
    if (items.length >= 50) break;
  }
  return items;
}
