/**
 * Zero-Zod runtime offer metadata and probe status parsers/serializers.
 *
 * @module shared/offer-metadata-runtime
 */

import { parseJsonObjectInput, readRequiredStr } from "./runtime-parse-helpers";

/** Offer outbound delivery mode (`direct` or `redirect_302`). */
export type OfferOutboundMode = "direct" | "redirect_302";

/** Dead-link remediation policy for an offer. */
export type OfferOnDeadLink = "pause_and_fallback" | "alert_only" | "ignore";

/** Structured key-value offer specification item. */
export interface OfferSpecItem {
  key: string;
  value: string;
}

/** Validated structured offer metadata object. */
export interface OfferMetadata {
  productTitle?: string;
  price?: string;
  oldPrice?: string;
  couponCode?: string;
  rating?: number;
  imageUrl?: string;
  specs: OfferSpecItem[];
  manualLockedFields?: string[];
}

/** Validated offer link health probe status. */
export interface OfferProbeStatus {
  ok: boolean;
  statusCode: number | null;
  hopCount: number;
  domains: string[];
  firstHopDomain: string | null;
  lastHopDomain: string | null;
  finalUrl: string | null;
  error?: string | null;
  checkedAt: string;
}

const STRING_META_KEYS = ["productTitle", "price", "oldPrice", "couponCode", "imageUrl"] as const;
const STRING_META_MAX: Record<(typeof STRING_META_KEYS)[number], number> = {
  productTitle: 200,
  price: 64,
  oldPrice: 64,
  couponCode: 64,
  imageUrl: 2048,
};

function parseNullableTrimmed(raw: unknown, minLen: number, maxLen: number): string | null | undefined {
  if (raw === null) return null;
  const parsed = readRequiredStr(raw, minLen, maxLen, true);
  return parsed === null ? undefined : parsed;
}

function parseSpecItems(raw: unknown): OfferSpecItem[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 50) return null;
  const out: OfferSpecItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const obj = entry as Record<string, unknown>;
    const key = readRequiredStr(obj.key, 1, 80, true);
    const value = readRequiredStr(obj.value, 1, 500, true);
    if (key === null || value === null) return null;
    out.push({ key, value });
  }
  return out;
}

function parseLockedFields(raw: unknown): string[] | undefined | null {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 32) return null;
  const out: string[] = [];
  for (const item of raw) {
    const s = readRequiredStr(item, 1, 64, true);
    if (s === null) return null;
    out.push(s);
  }
  return out;
}

/** Returns a default empty `OfferMetadata` object. */
export function emptyOfferMetadata(): OfferMetadata {
  return { specs: [] };
}

function parseOfferMetadataObject(obj: Record<string, unknown>): OfferMetadata | null {
  const specs = parseSpecItems(obj.specs);
  if (!specs) return null;
  const manualLockedFields = parseLockedFields(obj.manualLockedFields);
  if (manualLockedFields === null) return null;
  if (
    obj.rating !== undefined &&
    (typeof obj.rating !== "number" || !Number.isFinite(obj.rating) || obj.rating < 0 || obj.rating > 5)
  ) {
    return null;
  }
  const out: OfferMetadata = { specs };
  for (const key of STRING_META_KEYS) {
    if (obj[key] === undefined) continue;
    const val = readRequiredStr(obj[key], 0, STRING_META_MAX[key], true);
    if (val === null) return null;
    out[key] = val;
  }
  if (obj.rating !== undefined) out.rating = obj.rating;
  if (manualLockedFields !== undefined) out.manualLockedFields = manualLockedFields;
  return out;
}

/** Parses raw JSON string or object into `OfferMetadata`, falling back to defaults if invalid. */
export function parseOfferMetadata(raw: unknown): OfferMetadata {
  const obj = parseJsonObjectInput(raw);
  if (!obj) return emptyOfferMetadata();
  return parseOfferMetadataObject(obj) ?? emptyOfferMetadata();
}

/** Serializes `OfferMetadata` to a JSON string, or `null` when empty/default. */
export function serializeOfferMetadata(meta: OfferMetadata | null | undefined): string | null {
  if (!meta) return null;
  const data = parseOfferMetadataObject(meta as unknown as Record<string, unknown>);
  if (!data) return null;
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

function parseIntInRange(raw: unknown, min: number, max: number): number | null {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= min && raw <= max ? raw : null;
}

function parseDomains(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > 32) return null;
  const out: string[] = [];
  for (const d of raw) {
    const val = readRequiredStr(d, 1, 255, true);
    if (val === null) return null;
    out.push(val);
  }
  return out;
}

/** Parses raw probe status JSON or object into `OfferProbeStatus`, or `null` if invalid. */
export function parseOfferProbeStatus(raw: unknown): OfferProbeStatus | null {
  const obj = parseJsonObjectInput(raw);
  if (!obj || typeof obj.ok !== "boolean") return null;
  const statusCode = obj.statusCode === null ? null : parseIntInRange(obj.statusCode, 0, 999);
  const hopCount = parseIntInRange(obj.hopCount, 0, 32);
  const domains = parseDomains(obj.domains);
  const firstHopDomain = parseNullableTrimmed(obj.firstHopDomain, 1, 255);
  const lastHopDomain = parseNullableTrimmed(obj.lastHopDomain, 1, 255);
  const finalUrl = parseNullableTrimmed(obj.finalUrl, 0, 2048);
  const checkedAt = readRequiredStr(obj.checkedAt, 1, 64, true);
  const required = [hopCount, domains, checkedAt];
  const nullable = [firstHopDomain, lastHopDomain, finalUrl];
  if ((obj.statusCode !== null && statusCode === null) || required.includes(null) || nullable.includes(undefined)) {
    return null;
  }
  const error = obj.error === undefined ? undefined : parseNullableTrimmed(obj.error, 0, 500);
  if (obj.error !== undefined && error === undefined) return null;
  return {
    ok: obj.ok,
    statusCode,
    hopCount: hopCount!,
    domains: domains!,
    firstHopDomain: firstHopDomain!,
    lastHopDomain: lastHopDomain!,
    finalUrl: finalUrl!,
    ...(error !== undefined ? { error } : {}),
    checkedAt: checkedAt!,
  };
}

/** 从粘贴文本解析电商规格 KV（支持 `Key: Value`、`Key：Value`、`Key\tValue`、`Key = Value`）。 */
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
