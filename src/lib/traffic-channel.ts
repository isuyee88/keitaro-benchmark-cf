// src/lib/traffic-channel.ts —— 全渠道来源识别分类器 & W3C traceparent 解析（SSOT）。
// 权威规范：docs/superpowers/specs/2026-12-12-observability-identity-and-attribution-telemetry.md §1 / §3

export const TRAFFIC_CHANNELS = [
  "paid_search",
  "paid_social",
  "paid_push_native",
  "email",
  "organic_search",
  "organic_social",
  "referral",
  "direct",
] as const;

export type TrafficChannel = (typeof TRAFFIC_CHANNELS)[number];

export const FP_HASH_RE = /^h1:[0-9a-f]{32}$/;
export const W3C_TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

const ALL_ZERO_TRACE_ID = "0".repeat(32);
const ALL_ZERO_SPAN_ID = "0".repeat(16);

export interface ParsedTraceParent {
  traceparent: string;
  traceId: string;
  spanId: string;
}

/**
 * 解析并校验 W3C Trace Context `traceparent` 头（version `00`）。
 * 拒绝全零 trace-id / parent-id 与非法格式，归一化为小写。
 */
export function parseTraceParent(header: string | null | undefined): ParsedTraceParent | null {
  if (typeof header !== "string") return null;
  const normalized = header.trim().toLowerCase();
  const match = W3C_TRACEPARENT_RE.exec(normalized);
  if (!match) return null;
  const [, traceId, spanId] = match;
  if (!traceId || !spanId || traceId === ALL_ZERO_TRACE_ID || spanId === ALL_ZERO_SPAN_ID) {
    return null;
  }
  return { traceparent: normalized, traceId, spanId };
}

export interface TrafficChannelInput {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  gclid?: string;
  gbraid?: string;
  wbraid?: string;
  msclkid?: string;
  fbclid?: string;
  ttclid?: string;
  liFatId?: string;
  rdtCid?: string;
  referrer?: string;
  siteHost?: string;
  explicitChannel?: TrafficChannel;
}

export interface TrafficChannelResult {
  channel: TrafficChannel;
  searchEngine: string | null;
  defaultSourceId: string;
}

const DEFAULT_SOURCE_BY_CHANNEL: Record<TrafficChannel, string> = {
  paid_search: "paid_search",
  paid_social: "paid_social",
  paid_push_native: "paid_push_native",
  email: "emdash_email",
  organic_search: "emdash_organic_search",
  organic_social: "emdash_organic_social",
  referral: "emdash_referral",
  direct: "emdash_direct",
};

const PAID_SEARCH_MEDIUMS = new Set(["cpc", "ppc", "paidsearch", "paid_search", "paid-search", "sem"]);
const PAID_SOCIAL_MEDIUMS = new Set(["paid_social", "paidsocial", "paid-social", "social_ads", "social-ads"]);
const PAID_PUSH_NATIVE_MEDIUMS = new Set(["push", "native", "pop", "display", "cpm", "banner", "paid"]);
const EMAIL_MEDIUMS = new Set(["email", "newsletter"]);

const NON_SEARCH_SUBDOMAINS = new Set([
  "mail",
  "docs",
  "drive",
  "calendar",
  "meet",
  "ads",
  "analytics",
  "sites",
  "finance",
  "sports",
  "disk",
  "cloud",
  "translate",
  "play",
  "maps",
  "accounts",
  "console",
  "workspace",
  "sheets",
  "slides",
  "forms",
  "photos",
  "chat",
  "groups",
  "classroom",
  "keep",
  "contacts",
  "pay",
  "wallet",
  "store",
  "support",
  "developers",
  "developer",
  "admin",
  "music",
  "tv",
  "weather",
  "shopping",
  "news",
]);

function hasExcludedSubdomainPrefix(host: string, domainSuffixRe: RegExp): boolean {
  const match = domainSuffixRe.exec(host);
  if (!match) return true;
  const prefix = host.slice(0, match.index);
  if (!prefix) return false;
  const labels = prefix.replace(/\.+$/, "").split(".").filter(Boolean);
  return labels.some((label) => NON_SEARCH_SUBDOMAINS.has(label));
}

const GOOGLE_DOMAIN_RE = /(?:^|\.)google\.(?:com|[a-z]{2,3}(?:\.[a-z]{2})?)$/;
const YAHOO_DOMAIN_RE = /(?:^|\.)yahoo\.(?:com|co\.jp)$/;
const YANDEX_DOMAIN_RE = /(?:^|\.)yandex\.[a-z]{2,4}$/;

const SEARCH_ENGINE_RULES: ReadonlyArray<{ engine: string; match: (host: string) => boolean }> = [
  {
    engine: "google",
    match: (h) => GOOGLE_DOMAIN_RE.test(h) && !hasExcludedSubdomainPrefix(h, GOOGLE_DOMAIN_RE),
  },
  { engine: "bing", match: (h) => h === "bing.com" || h.endsWith(".bing.com") },
  {
    engine: "yahoo",
    match: (h) => YAHOO_DOMAIN_RE.test(h) && !hasExcludedSubdomainPrefix(h, YAHOO_DOMAIN_RE),
  },
  { engine: "duckduckgo", match: (h) => h === "duckduckgo.com" || h.endsWith(".duckduckgo.com") },
  { engine: "baidu", match: (h) => h === "baidu.com" || h.endsWith(".baidu.com") },
  {
    engine: "yandex",
    match: (h) => YANDEX_DOMAIN_RE.test(h) && !hasExcludedSubdomainPrefix(h, YANDEX_DOMAIN_RE),
  },
  { engine: "sogou", match: (h) => h === "sogou.com" || h.endsWith(".sogou.com") },
  { engine: "brave", match: (h) => h === "search.brave.com" || h.endsWith(".search.brave.com") },
  { engine: "ecosia", match: (h) => h === "ecosia.org" || h.endsWith(".ecosia.org") },
  { engine: "perplexity", match: (h) => h === "perplexity.ai" || h.endsWith(".perplexity.ai") },
  { engine: "chatgpt", match: (h) => h === "chatgpt.com" || h.endsWith(".chatgpt.com") || h === "chat.openai.com" },
];

const SOCIAL_DOMAINS = [
  "reddit.com",
  "x.com",
  "twitter.com",
  "t.co",
  "facebook.com",
  "fb.com",
  "instagram.com",
  "tiktok.com",
  "youtube.com",
  "youtu.be",
  "linkedin.com",
  "lnkd.in",
  "pinterest.com",
  "pin.it",
  "quora.com",
  "zhihu.com",
  "xiaohongshu.com",
  "xhslink.com",
  "bilibili.com",
  "b23.tv",
] as const;

function nonEmpty(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeHost(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim().toLowerCase().replace(/\.+$/, "");
  if (!trimmed) return "";
  if (trimmed.includes("://")) {
    try {
      return new URL(trimmed).hostname.toLowerCase().replace(/\.+$/, "");
    } catch {
      return "";
    }
  }
  return trimmed.split("/")[0]?.split(":")[0] ?? "";
}

function stripWww(host: string): string {
  return host.startsWith("www.") ? host.slice(4) : host;
}

function extractReferrerHost(referrer: string | undefined): string | null {
  if (!nonEmpty(referrer)) return null;
  try {
    const parsed = new URL(referrer!.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    return host || null;
  } catch {
    return null;
  }
}

function detectSearchEngine(host: string | null): string | null {
  if (!host) return null;
  for (const rule of SEARCH_ENGINE_RULES) {
    if (rule.match(host)) return rule.engine;
  }
  return null;
}

function isOrganicSocialHost(host: string | null): boolean {
  if (!host) return false;
  return SOCIAL_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function isSameSiteHost(refHost: string, siteHost: string): boolean {
  if (!refHost || !siteHost) return false;
  return stripWww(refHost) === stripWww(siteHost);
}

function makeResult(channel: TrafficChannel, searchEngine: string | null = null): TrafficChannelResult {
  return {
    channel,
    searchEngine,
    defaultSourceId: DEFAULT_SOURCE_BY_CHANNEL[channel],
  };
}

function classifyByPaidOrMedium(input: TrafficChannelInput): TrafficChannel | null {
  const medium = input.utmMedium?.trim().toLowerCase() ?? "";
  if (nonEmpty(input.gclid) || nonEmpty(input.gbraid) || nonEmpty(input.wbraid) || nonEmpty(input.msclkid)) {
    return "paid_search";
  }
  if (PAID_SEARCH_MEDIUMS.has(medium)) return "paid_search";
  if (nonEmpty(input.fbclid) || nonEmpty(input.ttclid) || nonEmpty(input.liFatId) || nonEmpty(input.rdtCid)) {
    return "paid_social";
  }
  if (PAID_SOCIAL_MEDIUMS.has(medium)) return "paid_social";
  if (PAID_PUSH_NATIVE_MEDIUMS.has(medium)) return "paid_push_native";
  if (EMAIL_MEDIUMS.has(medium)) return "email";
  return null;
}

/**
 * 按 SSOT 8 级确定性优先级判定流量渠道。
 * 显式付费点击令牌与 utm_medium 优先于自然 referrer 与显式 channel 覆盖。
 */
export function classifyTrafficChannel(input: TrafficChannelInput): TrafficChannelResult {
  const paidOrMedium = classifyByPaidOrMedium(input);
  if (paidOrMedium) return makeResult(paidOrMedium);

  const refHost = extractReferrerHost(input.referrer);
  const searchEngine = detectSearchEngine(refHost);

  if (input.explicitChannel) {
    return makeResult(input.explicitChannel, input.explicitChannel === "organic_search" ? searchEngine : null);
  }
  if (searchEngine) return makeResult("organic_search", searchEngine);
  if (isOrganicSocialHost(refHost)) return makeResult("organic_social");

  const normalizedSiteHost = normalizeHost(input.siteHost);
  if (!refHost || isSameSiteHost(refHost, normalizedSiteHost)) {
    return makeResult("direct");
  }
  return makeResult("referral");
}
