/**
 * @module shared/landing-modular
 * Zod schemas and TypeScript contracts for modular landing page templates.
 */
import { z } from "zod";

/** Maximum byte size (256 KiB) for serialized modular landing content. */
export const MODULAR_LANDING_MAX_BYTES = 262_144; // 256 KB

/** Supported visual theme identifiers for modular landings. */
export const LANDING_THEMES = [
  "rehub-green",
  "repick-corner",
  "versus-battle",
  "coupon-hub",
  "editorial-presell",
  "dark-fintech",
  "minimal-bridge",
  "mobile-app",
] as const;

/** Union of supported modular landing theme IDs. */
export type LandingThemeId = (typeof LANDING_THEMES)[number];

/** Supported traffic channel categories for modular landings. */
export const TRAFFIC_CHANNELS = ["cps", "native", "search", "push", "custom"] as const;
/** Union of supported traffic channel IDs. */
export type TrafficChannelId = (typeof TRAFFIC_CHANNELS)[number];

/** Supported modular landing page block types. */
export const BLOCK_TYPES = [
  "trust_header",
  "hero",
  "methodology_author",
  "offer_box",
  "top_list",
  "comparison_table",
  "versus_box",
  "rich_media",
  "quiz",
  "smart_form",
  "social_proof",
  "faq_accordion",
  "compliance_footer",
] as const;

/** Union of supported modular block type strings. */
export type ModularBlockType = (typeof BLOCK_TYPES)[number];

/** Supported per-block device visibility modes. */
export const BLOCK_DEVICE_VISIBILITY = ["all", "mobile", "desktop"] as const;
/** Union of supported block device visibility values. */
export type BlockDeviceVisibility = (typeof BLOCK_DEVICE_VISIBILITY)[number];

/** Zod schema for landing theme selection with default fallback. */
export const landingThemeSchema = z.enum(LANDING_THEMES).default("rehub-green");
/** Zod schema for traffic channel selection with default fallback. */
export const trafficChannelSchema = z.enum(TRAFFIC_CHANNELS).default("cps");
/** Zod schema validating modular block type identifiers. */
export const modularBlockTypeSchema = z.enum(BLOCK_TYPES);
/** Zod schema validating per-block device visibility. */
export const blockDeviceVisibilitySchema = z.enum(BLOCK_DEVICE_VISIBILITY).default("all");

/** Zod schema for a single item inside list-based modular blocks. */
export const modularListItemSchema = z.object({
  rank: z.number().int().min(1).max(100).default(1),
  title: z.string().trim().min(1).max(200),
  badge: z.string().trim().max(64).optional().default(""),
  rating: z.string().trim().max(32).optional().default(""),
  image: z.string().trim().max(1000).optional().default(""),
  summary: z.string().trim().max(2000).optional().default(""),
  pros: z.array(z.string().trim().max(240)).max(12).optional().default([]),
  cons: z.array(z.string().trim().max(240)).max(8).optional().default([]),
  price: z.string().trim().max(64).optional().default(""),
  couponCode: z.string().trim().max(64).optional().default(""),
  ctaText: z.string().trim().max(80).optional().default("Learn More"),
  ctaUrl: z.string().trim().max(1000).optional().default("{target}"),
});

/** Zod schema for a modular landing block entry. */
export const modularBlockSchema = z.object({
  id: z.string().trim().min(1).max(64),
  type: modularBlockTypeSchema,
  enabled: z.boolean().default(true),
  label: z.string().trim().max(80).optional().default(""),
  deviceVisibility: blockDeviceVisibilitySchema.optional().default("all"),
  anchorId: z.string().trim().max(48).optional().default(""),
  props: z.record(z.string(), z.unknown()).default({}),
});

/** Zod schema for floating CTA/bar configuration on modular landings. */
export const floatingConfigSchema = z.object({
  stickyBarEnabled: z.boolean().default(false),
  stickyBarText: z.string().trim().max(160).optional().default("Limited Time Offer"),
  stickyBarPrice: z.string().trim().max(40).optional().default(""),
  stickyBarCtaText: z.string().trim().max(60).optional().default("Claim Offer"),
  stickyBarCtaUrl: z.string().trim().max(1000).optional().default("{target}"),
  showAfterScroll: z.boolean().default(true),
  countdownEnabled: z.boolean().default(false),
  countdownText: z.string().trim().max(140).optional().default("Special Offer Ends In"),
  countdownMinutes: z.number().int().min(1).max(1440).default(15),
  stickyTocEnabled: z.boolean().default(false),
});

/** Zod schema for client-side tracking pixels and smart Sub ID click-injection settings. */
export const trackingConfigSchema = z.object({
  subIdParams: z.record(z.string().trim().min(1).max(32), z.string().trim().max(120)).default({}),
  metaPixelId: z.string().trim().max(64).optional().default(""),
  googleAdsId: z.string().trim().max(64).optional().default(""),
  taboolaPixelId: z.string().trim().max(64).optional().default(""),
  tiktokPixelId: z.string().trim().max(64).optional().default(""),
  customHeadHtml: z.string().max(8192).optional().default(""),
  trackCtaClicks: z.boolean().default(true),
  autoSubIdEnabled: z.boolean().optional().default(true),
  affiliateNetwork: z.string().trim().max(48).optional().default("auto"),
  customSubIdParam: z.string().trim().max(32).optional().default(""),
  subIdPlacement: z.enum(["after_offer_id", "append"]).optional().default("after_offer_id"),
  clickIdSource: z.enum(["auto", "url_or_uuid", "uuid"]).optional().default("auto"),
  offerLinkSelector: z
    .string()
    .trim()
    .max(120)
    .optional()
    .default("a[data-lp-cta], a[data-tc-direct], a[data-offer-link]"),
  beaconEndpoint: z.string().trim().max(240).optional().default("/cta/beacon"),
});

/** Zod schema for the complete modular landing content payload. */
export const modularContentSchema = z.object({
  theme: landingThemeSchema.optional().default("rehub-green"),
  title: z.string().trim().max(200).optional().default(""),
  subtitle: z.string().trim().max(500).optional().default(""),
  badge: z.string().trim().max(80).optional().default(""),
  heroImage: z.string().trim().max(1000).optional().default(""),
  ctaText: z.string().trim().max(80).optional().default("Continue"),
  ctaUrl: z.string().trim().max(1000).optional().default("{target}"),
  disclaimer: z.string().trim().max(2000).optional().default(""),
  richBodyHtml: z.string().max(131_072).optional().default(""),
  items: z.array(modularListItemSchema).max(20).optional().default([]),
  blocks: z.array(modularBlockSchema).max(40).optional().default([]),
  floating: floatingConfigSchema.optional(),
  tracking: trackingConfigSchema.optional(),
});

/** Zod schema for landing template API/storage payloads. */
export const landingTemplatePayloadSchema = z.object({
  name: z.string().trim().min(1).max(120),
  channel: trafficChannelSchema.optional().default("custom"),
  description: z.string().trim().max(500).optional().default(""),
  theme: landingThemeSchema.optional().default("rehub-green"),
  template_url: z.string().trim().max(1000).nullable().optional().default(null),
  modular_content_json: z.union([z.string(), modularContentSchema]),
});

/** Inferred type for a modular list item. */
export type ModularListItem = z.infer<typeof modularListItemSchema>;
/** Inferred type for a modular landing block. */
export type ModularBlock = z.infer<typeof modularBlockSchema>;
/** Inferred type for floating CTA/bar settings. */
export type FloatingConfig = z.infer<typeof floatingConfigSchema>;
/** Inferred type for modular landing tracking settings. */
export type TrackingConfig = z.infer<typeof trackingConfigSchema>;
/** Inferred validated modular landing content object. */
export type ModularContent = z.infer<typeof modularContentSchema>;
/** Inferred raw input accepted by `modularContentSchema`. */
export type ModularContentInput = z.input<typeof modularContentSchema>;
/** Inferred landing template payload type. */
export type LandingTemplatePayload = z.infer<typeof landingTemplatePayloadSchema>;

/**
 * Parses raw JSON or object input into a validated `ModularContent` object, or `null` on failure.
 * @param raw - Unknown input value.
 * @returns Validated modular content or `null`.
 */
export function parseModularContent(raw: unknown): ModularContent | null {
  if (raw == null || raw === "") return null;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const parsed = modularContentSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const SAFE_URL_PROTOCOLS = /^(https?:|\/|#|mailto:)/i;

/**
 * 轻量级白名单 HTML 清洗器（Workers 无 DOM 环境下运行）：
 * - 移除 <script>/<style>/<iframe>/<object>/<embed>/<form>/<svg> 及其内容；
 * - 移除所有 on* 事件属性与 javascript:/vbscript:/data:(非图片) 协议；
 * - 仅保留安全排版/富媒体标签。
 */
export function sanitizeRichHtml(rawHtml: string): string {
  if (!rawHtml) return "";
  let cleaned = rawHtml
    .replace(/<(script|style|iframe|object|embed|form|svg|math|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|style|iframe|object|embed|form|svg|math|noscript)\b[^>]*\/?>/gi, "");

  const allowedTags = new Set([
    "p",
    "br",
    "hr",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "del",
    "mark",
    "a",
    "ul",
    "ol",
    "li",
    "h1",
    "h2",
    "h3",
    "h4",
    "blockquote",
    "code",
    "pre",
    "img",
    "figure",
    "figcaption",
    "span",
    "div",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
  ]);

  cleaned = cleaned.replace(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g, (full, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase();
    if (!allowedTags.has(tag)) return "";
    if (full.startsWith("</")) return `</${tag}>`;

    const safeAttrs = sanitizeTagAttributes(tag, rawAttrs);
    const selfClosing = tag === "br" || tag === "hr" || tag === "img" ? " /" : "";
    const attrStr = safeAttrs.length ? " " + safeAttrs.join(" ") : "";
    return `<${tag}${attrStr}${selfClosing}>`;
  });

  return cleaned;
}

const ALLOWED_ATTRS_BY_TAG: Record<string, Set<string>> = {
  a: new Set(["target", "rel"]),
  img: new Set(["alt", "width", "height", "loading"]),
};

function isAllowedUrlAttr(attrName: string, trimmed: string): boolean {
  if (attrName === "src" && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed)) return true;
  if (trimmed === "{target}" || trimmed.startsWith("{target}")) return true;
  if (/^\{\{offer:/i.test(trimmed)) return true;
  if (/^\{(click_id|subid|campaign_id)\}/i.test(trimmed)) return true;
  return SAFE_URL_PROTOCOLS.test(trimmed);
}

function sanitizeSingleAttr(tagSpecific: Set<string> | undefined, attrName: string, attrVal: string): string | null {
  if (!attrName || attrName.startsWith("on") || attrName === "style" || attrName === "srcdoc") {
    return null;
  }
  if (attrName === "href" || attrName === "src") {
    const trimmed = attrVal.trim();
    return isAllowedUrlAttr(attrName, trimmed) ? `${attrName}="${escapeAttr(trimmed)}"` : null;
  }
  if (attrName === "class" || tagSpecific?.has(attrName)) {
    return `${attrName}="${escapeAttr(attrVal)}"`;
  }
  return null;
}

function sanitizeTagAttributes(tag: string, rawAttrs: string): string[] {
  const safeAttrs: string[] = [];
  const attrPattern = /([a-zA-Z0-9:-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  const tagSpecific = ALLOWED_ATTRS_BY_TAG[tag];

  for (const m of rawAttrs.matchAll(attrPattern)) {
    const attrName = (m[1] ?? "").toLowerCase();
    const attrVal = m[2] ?? m[3] ?? m[4] ?? "";
    const formatted = sanitizeSingleAttr(tagSpecific, attrName, attrVal);
    if (formatted) safeAttrs.push(formatted);
  }
  if (tag === "a" && !safeAttrs.some((a) => a.startsWith("rel="))) {
    safeAttrs.push('rel="noreferrer noopener"');
  }
  return safeAttrs;
}

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
