/**
 * Platform-specific CAPI event payload builders and endpoint resolution.
 *
 * @module lib/capi/payloads
 */

import {
  FB_DEFAULT_API_VERSION,
  FB_EVENTS_URL,
  GOOGLE_EVENTS_URL,
  REDDIT_EVENTS_URL,
  TIKTOK_EVENTS_URL,
} from "./runtime-config";
import { normalizeEmail, normalizePhoneE164Digits, sha256PiiHex } from "./pii-normalize";
import type { CapiConfig, CapiConversionEventInput, CapiEventPayload, CapiPlatform, CapiSecretEnv } from "./types";

async function sha256Hex(value: string): Promise<string> {
  return sha256PiiHex(value);
}

async function hashOptionalPii(event: CapiConversionEventInput): Promise<{ em?: string; ph?: string }> {
  const normEmail = normalizeEmail(event.email);
  const normPhone = normalizePhoneE164Digits(event.phone);
  const [em, ph] = await Promise.all([
    normEmail ? sha256PiiHex(normEmail) : Promise.resolve(undefined),
    normPhone ? sha256PiiHex(normPhone) : Promise.resolve(undefined),
  ]);
  return { ...(em ? { em } : {}), ...(ph ? { ph } : {}) };
}

/** Formats a raw `fbclid` into Meta's `fb.1.<timestamp_ms>.<fbclid>` `fbc` cookie string. */
export function formatFbc(fbclid: string, capturedAtIso?: string): string {
  if (fbclid.startsWith("fb.")) return fbclid;
  const ms = capturedAtIso ? Date.parse(capturedAtIso) : Date.now();
  const ts = Number.isFinite(ms) ? ms : Date.now();
  return `fb.1.${ts}.${fbclid}`;
}

/** Sanitizes `sub_ids` alias entries before embedding them in outbound CAPI event payloads. */
export function sanitizeSubIds(subIds: unknown, limit = 16): Record<string, string | number> {
  if (!subIds || typeof subIds !== "object") return {};
  const out: Record<string, string | number> = {};
  const entries = Object.entries(subIds as Record<string, unknown>);
  for (const [key, value] of entries) {
    if (Object.keys(out).length >= limit) break;
    if (!/^[A-Za-z0-9_]{1,32}$/.test(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "string" && value.length > 0 && value.length <= 200) out[key] = value;
  }
  return out;
}

/** Converts an ISO8601 timestamp string to whole Unix seconds, falling back to `nowMs`. */
export function unixSeconds(iso: string, nowMs = Date.now()): number {
  const ms = !Number.isNaN(Date.parse(iso)) ? Date.parse(iso) : nowMs;
  return Math.floor(ms / 1000);
}

function baseEvent(event: CapiConversionEventInput, eventName: string) {
  return {
    event_id: event.conversionId,
    event_time: unixSeconds(event.createdAt),
    event: eventName,
    click_id: event.clickId,
    campaign_id: event.campaignId ?? undefined,
    offer_id: event.offerId ?? undefined,
    source_id: event.sourceId ?? undefined,
    status: event.status ?? undefined,
    value: typeof event.revenue === "number" && Number.isFinite(event.revenue) ? event.revenue : 0,
  };
}

async function buildFacebookUserData(event: CapiConversionEventInput): Promise<Record<string, unknown>> {
  const userData: Record<string, unknown> = {};
  if (event.clientIp) userData.client_ip_address = event.clientIp;
  if (event.clientUserAgent) userData.client_user_agent = event.clientUserAgent;
  const fbc = event.fbc || (event.fbclid ? formatFbc(event.fbclid, event.createdAt) : undefined);
  if (fbc) userData.fbc = fbc;
  if (event.fbp) userData.fbp = event.fbp;
  if (event.externalId) userData.external_id = await sha256Hex(event.externalId);
  const pii = await hashOptionalPii(event);
  if (pii.em) userData.em = [pii.em];
  if (pii.ph) userData.ph = [pii.ph];
  return userData;
}

/** Builds a Meta Conversions API (`graph.facebook.com/<version>/<pixel>/events`) payload. */
export async function facebookEventPayload(
  events: CapiConversionEventInput[],
  eventName: string,
  currency: string,
  testEventCode?: string,
): Promise<CapiEventPayload> {
  const data = await Promise.all(
    events.map(async (event) => {
      const base = baseEvent(event, eventName);
      const eventCurrency = event.currency?.trim().toUpperCase() || currency;
      const customData: Record<string, unknown> = {
        value: base.value,
        currency: eventCurrency,
        content_ids: event.offerId != null && event.offerId !== "" ? [event.offerId] : undefined,
        click_id: event.clickId,
      };
      const cleaned = sanitizeSubIds(event.subIds);
      if (Object.keys(cleaned).length > 0) customData.sub_ids = cleaned;
      const userData = await buildFacebookUserData(event);

      return {
        event_name: base.event,
        event_time: base.event_time,
        event_id: base.event_id,
        action_source: "website",
        ...(event.eventSourceUrl ? { event_source_url: event.eventSourceUrl } : {}),
        ...(Object.keys(userData).length > 0 ? { user_data: userData } : {}),
        custom_data: customData,
      };
    }),
  );
  return {
    raw: { data, ...(testEventCode && testEventCode.length > 0 ? { test_event_code: testEventCode } : {}) },
    eventIds: events.map((e) => e.conversionId),
  };
}

/** Builds a TikTok Events API (`business-api.tiktok.com/open_api/v1.3/event/track/`) payload. */
export async function tiktokEventPayload(
  events: CapiConversionEventInput[],
  eventName: string,
  currency: string,
): Promise<CapiEventPayload> {
  const data = await Promise.all(
    events.map(async (event) => {
      const base = baseEvent(event, eventName);
      const eventCurrency = event.currency?.trim().toUpperCase() || currency;
      const properties: Record<string, unknown> = {
        value: base.value,
        currency: eventCurrency,
        content_id: event.offerId ?? undefined,
        content_type: "product",
        order_id: event.conversionId,
        click_id: event.clickId,
      };
      const cleaned = sanitizeSubIds(event.subIds);
      if (Object.keys(cleaned).length > 0) properties.sub_ids = cleaned;

      const user: Record<string, unknown> = {};
      if (event.clientIp) user.ip = event.clientIp;
      if (event.clientUserAgent) user.user_agent = event.clientUserAgent;
      if (event.ttclid) user.ttclid = event.ttclid;
      if (event.externalId) user.external_id = await sha256Hex(event.externalId);
      const pii = await hashOptionalPii(event);
      if (pii.em) user.email = pii.em;
      if (pii.ph) user.phone_number = pii.ph;

      return {
        event: base.event,
        event_time: base.event_time,
        event_id: base.event_id,
        ...(Object.keys(user).length > 0 ? { user } : {}),
        ...(event.eventSourceUrl ? { page: { url: event.eventSourceUrl } } : {}),
        properties,
      };
    }),
  );
  return { raw: { event_source: "web", data }, eventIds: events.map((e) => e.conversionId) };
}

/** Builds a Google Enhanced Conversions / GA4 Measurement Protocol payload with `transaction_id = event_id = conversionId`. */
export async function googleEventPayload(
  events: CapiConversionEventInput[],
  eventName: string,
  currency: string,
): Promise<CapiEventPayload> {
  const firstClickId = events[0]?.clickId || "server";
  const mapped = await Promise.all(
    events.map(async (event) => {
      const base = baseEvent(event, eventName);
      const eventCurrency = event.currency?.trim().toUpperCase() || currency;
      const cleaned = sanitizeSubIds(event.subIds);
      const pii = await hashOptionalPii(event);
      return {
        name: base.event,
        params: {
          transaction_id: base.event_id,
          event_id: base.event_id,
          value: base.value,
          currency: eventCurrency,
          click_id: event.clickId,
          ...(event.gclid ? { gclid: event.gclid } : {}),
          ...(event.wbraid ? { wbraid: event.wbraid } : {}),
          ...(event.gbraid ? { gbraid: event.gbraid } : {}),
          ...(event.campaignId ? { campaign_id: event.campaignId } : {}),
          ...(event.offerId ? { offer_id: event.offerId } : {}),
          ...(Object.keys(cleaned).length > 0 ? { sub_ids: cleaned } : {}),
          ...(pii.em ? { sha256_email_address: pii.em } : {}),
          ...(pii.ph ? { sha256_phone_number: pii.ph } : {}),
        },
      };
    }),
  );
  return {
    raw: {
      client_id: firstClickId,
      timestamp_micros: String(unixSeconds(events[0]?.createdAt ?? new Date().toISOString()) * 1_000_000),
      events: mapped,
    },
    eventIds: events.map((e) => e.conversionId),
  };
}

const REDDIT_TRACKING_TYPE_MAP: Record<string, string> = {
  pagevisit: "PAGE_VISIT",
  page_visit: "PAGE_VISIT",
  viewcontent: "VIEW_CONTENT",
  view_content: "VIEW_CONTENT",
  search: "SEARCH",
  addtocart: "ADD_TO_CART",
  add_to_cart: "ADD_TO_CART",
  addtowishlist: "ADD_TO_WISHLIST",
  add_to_wishlist: "ADD_TO_WISHLIST",
  purchase: "PURCHASE",
  lead: "LEAD",
  signup: "SIGN_UP",
  sign_up: "SIGN_UP",
};

function redditEventType(eventName: string): { tracking_type: string; custom_event_name?: string } {
  const normalized = eventName.trim().toLowerCase();
  const mapped = REDDIT_TRACKING_TYPE_MAP[normalized];
  if (mapped) return { tracking_type: mapped };
  return { tracking_type: "CUSTOM", custom_event_name: eventName.trim().slice(0, 64) };
}

/** Builds a Reddit Conversions API v3 (`ads-api.reddit.com/api/v3/pixels/{pixel_id}/conversion_events`) payload. */
export async function redditEventPayload(
  events: CapiConversionEventInput[],
  eventName: string,
  currency: string,
  testId?: string,
): Promise<CapiEventPayload> {
  const type = redditEventType(eventName);
  const mapped = await Promise.all(
    events.map(async (event) => {
      const base = baseEvent(event, eventName);
      const parsedMs = Date.parse(event.createdAt);
      const eventAt = Number.isFinite(parsedMs) ? parsedMs : Date.now();
      const clickId = event.rdtCid || event.externalId || undefined;
      const user: Record<string, unknown> = {};
      if (event.clientIp) user.ip_address = event.clientIp;
      if (event.clientUserAgent) user.user_agent = event.clientUserAgent;
      if (event.externalId) user.external_id = await sha256Hex(event.externalId);
      const pii = await hashOptionalPii(event);
      if (pii.em) user.email = pii.em;
      if (pii.ph) user.phone_number = pii.ph;
      const eventCurrency = event.currency?.trim().toUpperCase() || currency;
      return {
        ...(clickId ? { click_id: clickId } : {}),
        event_at: eventAt,
        action_source: "WEBSITE",
        ...(event.eventSourceUrl ? { event_source_url: event.eventSourceUrl } : {}),
        type,
        metadata: {
          conversion_id: base.event_id,
          currency: eventCurrency,
          value: base.value,
        },
        ...(Object.keys(user).length > 0 ? { user } : {}),
      };
    }),
  );
  return {
    raw: {
      data: {
        ...(testId && testId.length > 0 ? { test_id: testId } : {}),
        events: mapped,
      },
    },
    eventIds: events.map((e) => e.conversionId),
  };
}

/** Dispatches payload construction to the appropriate platform builder. */
export async function buildPlatformPayload(
  platform: CapiPlatform,
  events: CapiConversionEventInput[],
  eventName: string,
  currency: string,
  testEventCode?: string,
): Promise<CapiEventPayload> {
  if (platform === "facebook") return facebookEventPayload(events, eventName, currency, testEventCode);
  if (platform === "google") return googleEventPayload(events, eventName, currency);
  if (platform === "reddit") return redditEventPayload(events, eventName, currency, testEventCode);
  return tiktokEventPayload(events, eventName, currency);
}

/** Returns the fixed, token-free outbound endpoint URL for `platform`. */
export function providerEndpoint(platform: CapiPlatform, config: CapiConfig, env: CapiSecretEnv): string {
  if (platform === "facebook") {
    const apiVersion = env.FB_CAPI_API_VERSION?.trim() || FB_DEFAULT_API_VERSION;
    return FB_EVENTS_URL(apiVersion, config.facebook.sourceId);
  }
  if (platform === "google") return GOOGLE_EVENTS_URL(config.google.sourceId);
  if (platform === "reddit") return REDDIT_EVENTS_URL(config.reddit.sourceId);
  return TIKTOK_EVENTS_URL;
}
