/**
 * @module shared/landing-modular
 * Zod schemas (admin/web) + re-exported zero-Zod runtime modular landing parser and HTML sanitizer.
 */
import { z } from "zod";
import { BLOCK_DEVICE_VISIBILITY, BLOCK_TYPES, LANDING_THEMES, TRAFFIC_CHANNELS } from "./landing-modular-runtime";

export {
  BLOCK_DEVICE_VISIBILITY,
  BLOCK_TYPES,
  LANDING_THEMES,
  MODULAR_LANDING_MAX_BYTES,
  TRAFFIC_CHANNELS,
  parseModularContent,
  sanitizeRichHtml,
  type BlockDeviceVisibility,
  type FloatingConfig,
  type LandingThemeId,
  type ModularBlock,
  type ModularBlockType,
  type ModularContent,
  type ModularListItem,
  type TrackingConfig,
  type TrafficChannelId,
} from "./landing-modular-runtime";

export const landingThemeSchema = z.enum(LANDING_THEMES).default("rehub-green");
export const trafficChannelSchema = z.enum(TRAFFIC_CHANNELS).default("cps");
export const modularBlockTypeSchema = z.enum(BLOCK_TYPES);
export const blockDeviceVisibilitySchema = z.enum(BLOCK_DEVICE_VISIBILITY).default("all");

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

export const modularBlockSchema = z.object({
  id: z.string().trim().min(1).max(64),
  type: modularBlockTypeSchema,
  enabled: z.boolean().default(true),
  label: z.string().trim().max(80).optional().default(""),
  deviceVisibility: blockDeviceVisibilitySchema.optional().default("all"),
  anchorId: z.string().trim().max(48).optional().default(""),
  props: z.record(z.string(), z.unknown()).default({}),
});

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

export const trackingConfigSchema = z.object({
  subIdParams: z.record(z.string().trim().min(1).max(32), z.string().trim().max(120)).default({}),
  metaPixelId: z.string().trim().max(64).optional().default(""),
  googleAdsId: z.string().trim().max(64).optional().default(""),
  taboolaPixelId: z.string().trim().max(64).optional().default(""),
  tiktokPixelId: z.string().trim().max(64).optional().default(""),
  redditPixelId: z.string().trim().max(64).optional().default(""),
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

export const landingTemplatePayloadSchema = z.object({
  name: z.string().trim().min(1).max(120),
  channel: trafficChannelSchema.optional().default("custom"),
  description: z.string().trim().max(500).optional().default(""),
  theme: landingThemeSchema.optional().default("rehub-green"),
  template_url: z.string().trim().max(1000).nullable().optional().default(null),
  modular_content_json: z.union([z.string(), modularContentSchema]),
});

export type ModularContentInput = z.input<typeof modularContentSchema>;
export type LandingTemplatePayload = z.infer<typeof landingTemplatePayloadSchema>;
