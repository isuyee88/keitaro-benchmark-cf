import { z } from "zod";

export const offerOutboundModeSchema = z.enum(["direct", "redirect_302"]);
export type OfferOutboundMode = z.infer<typeof offerOutboundModeSchema>;

export const offerOnDeadLinkSchema = z.enum(["pause_and_fallback", "alert_only", "ignore"]);
export type OfferOnDeadLink = z.infer<typeof offerOnDeadLinkSchema>;

export const offerSpecItemSchema = z.object({
  key: z.string().trim().min(1).max(80),
  value: z.string().trim().min(1).max(500),
});
export type OfferSpecItem = z.infer<typeof offerSpecItemSchema>;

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
export type OfferMetadata = z.infer<typeof offerMetadataSchema>;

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
export type OfferProbeStatus = z.infer<typeof offerProbeStatusSchema>;

export function emptyOfferMetadata(): OfferMetadata {
  return { specs: [] };
}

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

export function serializeOfferMetadata(meta: OfferMetadata | null | undefined): string | null {
  if (!meta) return null;
  const parsed = offerMetadataSchema.safeParse(meta);
  if (!parsed.success) return null;
  const cleaned: OfferMetadata = {
    ...(parsed.data.productTitle ? { productTitle: parsed.data.productTitle } : {}),
    ...(parsed.data.price ? { price: parsed.data.price } : {}),
    ...(parsed.data.oldPrice ? { oldPrice: parsed.data.oldPrice } : {}),
    ...(parsed.data.couponCode ? { couponCode: parsed.data.couponCode } : {}),
    ...(parsed.data.rating !== undefined ? { rating: parsed.data.rating } : {}),
    ...(parsed.data.imageUrl ? { imageUrl: parsed.data.imageUrl } : {}),
    specs: parsed.data.specs,
    ...(parsed.data.manualLockedFields && parsed.data.manualLockedFields.length > 0
      ? { manualLockedFields: parsed.data.manualLockedFields }
      : {}),
  };
  const hasAny =
    Boolean(cleaned.productTitle) ||
    Boolean(cleaned.price) ||
    Boolean(cleaned.oldPrice) ||
    Boolean(cleaned.couponCode) ||
    cleaned.rating !== undefined ||
    Boolean(cleaned.imageUrl) ||
    cleaned.specs.length > 0 ||
    Boolean(cleaned.manualLockedFields?.length);
  return hasAny ? JSON.stringify(cleaned) : null;
}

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
