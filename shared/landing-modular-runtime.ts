/**
 * Zero-Zod runtime modular landing content parser (HTML sanitizer in `landing-html-sanitize.ts`).
 *
 * @module shared/landing-modular-runtime
 */

import {
  allPresent,
  isPlainObject,
  parseJsonObjectInput,
  readBoolField,
  readEnumField,
  readIntField,
  readRequiredEnum,
  readRequiredStr,
  readStrField,
  readTypedArray,
} from "./runtime-parse-helpers";
export { sanitizeRichHtml } from "./landing-html-sanitize";

export const MODULAR_LANDING_MAX_BYTES = 262_144;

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
export type LandingThemeId = (typeof LANDING_THEMES)[number];

export const TRAFFIC_CHANNELS = ["cps", "native", "search", "push", "custom"] as const;
export type TrafficChannelId = (typeof TRAFFIC_CHANNELS)[number];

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
export type ModularBlockType = (typeof BLOCK_TYPES)[number];

export const BLOCK_DEVICE_VISIBILITY = ["all", "mobile", "desktop"] as const;
export type BlockDeviceVisibility = (typeof BLOCK_DEVICE_VISIBILITY)[number];

export interface ModularListItem {
  rank: number;
  title: string;
  badge: string;
  rating: string;
  image: string;
  summary: string;
  pros: string[];
  cons: string[];
  price: string;
  couponCode: string;
  ctaText: string;
  ctaUrl: string;
}

export interface ModularBlock {
  id: string;
  type: ModularBlockType;
  enabled: boolean;
  label: string;
  deviceVisibility: BlockDeviceVisibility;
  anchorId: string;
  props: Record<string, unknown>;
}

export interface FloatingConfig {
  stickyBarEnabled: boolean;
  stickyBarText: string;
  stickyBarPrice: string;
  stickyBarCtaText: string;
  stickyBarCtaUrl: string;
  showAfterScroll: boolean;
  countdownEnabled: boolean;
  countdownText: string;
  countdownMinutes: number;
  stickyTocEnabled: boolean;
}

export interface TrackingConfig {
  subIdParams: Record<string, string>;
  metaPixelId: string;
  googleAdsId: string;
  taboolaPixelId: string;
  tiktokPixelId: string;
  redditPixelId: string;
  customHeadHtml: string;
  trackCtaClicks: boolean;
  autoSubIdEnabled: boolean;
  affiliateNetwork: string;
  customSubIdParam: string;
  subIdPlacement: "after_offer_id" | "append";
  clickIdSource: "auto" | "url_or_uuid" | "uuid";
  offerLinkSelector: string;
  beaconEndpoint: string;
}

export interface ModularContent {
  theme: LandingThemeId;
  title: string;
  subtitle: string;
  badge: string;
  heroImage: string;
  ctaText: string;
  ctaUrl: string;
  disclaimer: string;
  richBodyHtml: string;
  items: ModularListItem[];
  blocks: ModularBlock[];
  floating?: FloatingConfig;
  tracking?: TrackingConfig;
}

const THEME_SET: ReadonlySet<string> = new Set(LANDING_THEMES);
const BLOCK_TYPE_SET: ReadonlySet<string> = new Set(BLOCK_TYPES);
const VISIBILITY_SET: ReadonlySet<string> = new Set(BLOCK_DEVICE_VISIBILITY);
const PLACEMENT_SET: ReadonlySet<string> = new Set(["after_offer_id", "append"]);
const CLICK_ID_SRC_SET: ReadonlySet<string> = new Set(["auto", "url_or_uuid", "uuid"]);

function parseListItem(raw: unknown): ModularListItem | null {
  if (!isPlainObject(raw)) return null;
  const item = {
    rank: readIntField(raw.rank, 1, 1, 100),
    title: readRequiredStr(raw.title, 1, 200),
    badge: readStrField(raw.badge, "", 64),
    rating: readStrField(raw.rating, "", 32),
    image: readStrField(raw.image, "", 1000),
    summary: readStrField(raw.summary, "", 2000),
    pros: readTypedArray(raw.pros, 0, 12, (v) => readRequiredStr(v, 0, 240)),
    cons: readTypedArray(raw.cons, 0, 8, (v) => readRequiredStr(v, 0, 240)),
    price: readStrField(raw.price, "", 64),
    couponCode: readStrField(raw.couponCode, "", 64),
    ctaText: readStrField(raw.ctaText, "Learn More", 80),
    ctaUrl: readStrField(raw.ctaUrl, "{target}", 1000),
  };
  return allPresent(Object.values(item)) ? (item as ModularListItem) : null;
}

function parseBlock(raw: unknown): ModularBlock | null {
  if (!isPlainObject(raw)) return null;
  const props = raw.props === undefined ? {} : isPlainObject(raw.props) ? raw.props : null;
  const block = {
    id: readRequiredStr(raw.id, 1, 64),
    type: readRequiredEnum<ModularBlockType>(raw.type, BLOCK_TYPE_SET),
    enabled: readBoolField(raw.enabled, true),
    label: readStrField(raw.label, "", 80),
    deviceVisibility: readEnumField<BlockDeviceVisibility>(raw.deviceVisibility, VISIBILITY_SET, "all"),
    anchorId: readStrField(raw.anchorId, "", 48),
    props,
  };
  return allPresent(Object.values(block)) ? (block as ModularBlock) : null;
}

function parseFloating(raw: unknown): FloatingConfig | undefined | null {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) return null;
  const cfg = {
    stickyBarEnabled: readBoolField(raw.stickyBarEnabled, false),
    stickyBarText: readStrField(raw.stickyBarText, "Limited Time Offer", 160),
    stickyBarPrice: readStrField(raw.stickyBarPrice, "", 40),
    stickyBarCtaText: readStrField(raw.stickyBarCtaText, "Claim Offer", 60),
    stickyBarCtaUrl: readStrField(raw.stickyBarCtaUrl, "{target}", 1000),
    showAfterScroll: readBoolField(raw.showAfterScroll, true),
    countdownEnabled: readBoolField(raw.countdownEnabled, false),
    countdownText: readStrField(raw.countdownText, "Special Offer Ends In", 140),
    countdownMinutes: readIntField(raw.countdownMinutes, 15, 1, 1440),
    stickyTocEnabled: readBoolField(raw.stickyTocEnabled, false),
  };
  return allPresent(Object.values(cfg)) ? (cfg as FloatingConfig) : null;
}

function parseSubIdParams(raw: unknown): Record<string, string> | null {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = readRequiredStr(k, 1, 32);
    const val = readRequiredStr(v, 0, 120);
    if (key === null || val === null) return null;
    out[key] = val;
  }
  return out;
}

function parseTracking(raw: unknown): TrackingConfig | undefined | null {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) return null;
  const cfg = {
    subIdParams: parseSubIdParams(raw.subIdParams),
    metaPixelId: readStrField(raw.metaPixelId, "", 64),
    googleAdsId: readStrField(raw.googleAdsId, "", 64),
    taboolaPixelId: readStrField(raw.taboolaPixelId, "", 64),
    tiktokPixelId: readStrField(raw.tiktokPixelId, "", 64),
    redditPixelId: readStrField(raw.redditPixelId, "", 64),
    customHeadHtml: readStrField(raw.customHeadHtml, "", 8192, 0, false),
    trackCtaClicks: readBoolField(raw.trackCtaClicks, true),
    autoSubIdEnabled: readBoolField(raw.autoSubIdEnabled, true),
    affiliateNetwork: readStrField(raw.affiliateNetwork, "auto", 48),
    customSubIdParam: readStrField(raw.customSubIdParam, "", 32),
    subIdPlacement: readEnumField<"after_offer_id" | "append">(raw.subIdPlacement, PLACEMENT_SET, "after_offer_id"),
    clickIdSource: readEnumField<"auto" | "url_or_uuid" | "uuid">(raw.clickIdSource, CLICK_ID_SRC_SET, "auto"),
    offerLinkSelector: readStrField(
      raw.offerLinkSelector,
      "a[data-lp-cta], a[data-tc-direct], a[data-offer-link]",
      120,
    ),
    beaconEndpoint: readStrField(raw.beaconEndpoint, "/cta/beacon", 240),
  };
  return allPresent(Object.values(cfg)) ? (cfg as TrackingConfig) : null;
}

/** Parses raw JSON or object input into a validated `ModularContent` object, or `null` on failure. */
export function parseModularContent(raw: unknown): ModularContent | null {
  const value = parseJsonObjectInput(raw);
  if (!value) return null;
  const core = {
    theme: readEnumField<LandingThemeId>(value.theme, THEME_SET, "rehub-green"),
    title: readStrField(value.title, "", 200),
    subtitle: readStrField(value.subtitle, "", 500),
    badge: readStrField(value.badge, "", 80),
    heroImage: readStrField(value.heroImage, "", 1000),
    ctaText: readStrField(value.ctaText, "Continue", 80),
    ctaUrl: readStrField(value.ctaUrl, "{target}", 1000),
    disclaimer: readStrField(value.disclaimer, "", 2000),
    richBodyHtml: readStrField(value.richBodyHtml, "", 131_072, 0, false),
    items: readTypedArray(value.items, 0, 20, parseListItem),
    blocks: readTypedArray(value.blocks, 0, 40, parseBlock),
  };
  const floating = parseFloating(value.floating);
  const tracking = parseTracking(value.tracking);
  if (!allPresent(Object.values(core)) || floating === null || tracking === null) return null;
  return {
    ...(core as ModularContent),
    ...(floating !== undefined ? { floating } : {}),
    ...(tracking !== undefined ? { tracking } : {}),
  };
}
