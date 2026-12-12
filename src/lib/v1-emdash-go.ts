// src/lib/v1-emdash-go.ts —— EmDash `/go` 跨平面出站桥接契约与默认适配器（由 v1-contracts / v1-ports 聚合导出）。
import * as ipaddr from "ipaddr.js";
import { z } from "zod";

import { buildClickAttribution } from "../../shared/click-attribution";
import { isClickIdIdentity } from "../../shared/click-id";
import type { Env } from "../types";
import { writeClickDataPoint } from "./ae";
import { acquireClickAttributionStub, writeClickAttribution } from "./click-context-store";
import { isLikelyBot, parseBrowser, parseCountry, parseDevice, parseOs } from "./dimensions";

const EMDASH_SITE_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const EMDASH_OFFER_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
const EMDASH_SUB_ID_VALUE_RE = /^[\x21-\x7E]{1,100}$/;
const COUNTRY_CODE_RE = /^[A-Z]{2}$/;
const EMDASH_SUB_ID_KEYS = ["sub1", "sub2", "sub3", "sub4", "sub5"] as const;
const CLICK_ID_MACRO_RE = /(?:%7b|\{)(?:click_id|clickid|subid)(?:%7d|\})/gi;

export const EMDASH_AB_ARMS = ["direct_302", "emdash_landing"] as const;
export type EmdashAbArm = (typeof EMDASH_AB_ARMS)[number];

const BLOCKED_INTERNAL_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home", ".lan", ".arpa"] as const;

function isBlockedInternalHost(host: string): boolean {
  return !host || host === "localhost" || BLOCKED_INTERNAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function isSafePublicHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (isBlockedInternalHost(host)) return false;
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const isIpLiteral = bare.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bare) || /^0x[0-9a-f]+$|^\d+$/.test(bare);
  if (!isIpLiteral) return true;
  try {
    let address: ipaddr.IPv4 | ipaddr.IPv6 = ipaddr.parse(bare);
    if (address.kind() === "ipv6" && (address as ipaddr.IPv6).isIPv4MappedAddress()) {
      address = (address as ipaddr.IPv6).toIPv4Address();
    }
    return address.range() === "unicast";
  } catch {
    return false;
  }
}

/**
 * Validates that an EmDash `/go` target URL is strictly `https:`, has no embedded credentials
 * or macro braces in the authority segment, and does not target `localhost`, internal TLDs,
 * loopback, link-local, or private IP literals (SSRF / open-redirect guard).
 */
export function isSafeEmdashTargetUrl(value: string): boolean {
  const authority = /^https:\/\/([^/?#]*)/i.exec(value)?.[1];
  if (!authority || authority.includes("{") || authority.includes("}") || /%7[bd]/i.test(authority)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  return isSafePublicHost(url.hostname);
}

const emdashSubIdValueSchema = z
  .string()
  .trim()
  .regex(EMDASH_SUB_ID_VALUE_RE, "subId values must be 1..100 printable ASCII non-whitespace characters");

export const v1EmdashSubIdsSchema = z
  .object({
    sub1: emdashSubIdValueSchema.optional(),
    sub2: emdashSubIdValueSchema.optional(),
    sub3: emdashSubIdValueSchema.optional(),
    sub4: emdashSubIdValueSchema.optional(),
    sub5: emdashSubIdValueSchema.optional(),
  })
  .strict();

export type V1EmdashSubIds = z.infer<typeof v1EmdashSubIdsSchema>;

export const v1EmdashVisitorSchema = z
  .object({
    country: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .pipe(z.string().regex(COUNTRY_CODE_RE, "country must be a 2-letter ISO code"))
      .optional(),
    userAgent: z.string().max(512).optional(),
    referrer: z.string().max(512).optional(),
  })
  .strict();

export const v1EmdashGoSchema = z
  .object({
    siteKey: z.string().regex(EMDASH_SITE_KEY_RE, "siteKey must match /^[a-z0-9][a-z0-9_-]{0,63}$/"),
    offerSlug: z.string().regex(EMDASH_OFFER_SLUG_RE, "offerSlug must match /^[a-z0-9][a-z0-9-]{0,127}$/"),
    targetUrl: z
      .string()
      .min(1)
      .max(1024)
      .refine(
        isSafeEmdashTargetUrl,
        "targetUrl must be a public https:// URL without credentials, localhost, loopback, link-local, or private IPs",
      ),
    campaignId: z.string().trim().min(1).max(128).optional(),
    offerId: z.string().trim().min(1).max(128).optional(),
    flowId: z.string().trim().max(128).default(""),
    landingId: z.string().trim().max(128).default(""),
    sourceId: z.string().trim().min(1).max(128).default("emdash_organic"),
    incomingClickId: z
      .string()
      .refine(isClickIdIdentity, "incomingClickId must be a valid unified click ID or lowercase UUID")
      .optional(),
    placement: z.string().trim().max(64).optional(),
    emdashPostId: z.string().trim().max(128).optional(),
    abExp: z.string().trim().max(64).optional(),
    abArm: z.enum(EMDASH_AB_ARMS).optional(),
    subIds: v1EmdashSubIdsSchema.optional(),
    visitor: v1EmdashVisitorSchema.optional(),
  })
  .transform((data) => ({
    ...data,
    campaignId: data.campaignId ?? `emdash:${data.siteKey}`,
    offerId: data.offerId ?? data.offerSlug,
  }));

export type V1EmdashGoInput = z.infer<typeof v1EmdashGoSchema>;

export interface V1EmdashBridgeResult {
  clickId: string;
  redirectUrl: string;
  sourceId: string;
  campaignId: string;
  offerId: string;
  attributionScheduled: boolean;
  telemetryScheduled: boolean;
}

export interface V1EmdashBridgePort {
  issueOutbound(input: V1EmdashGoInput, ctx: { defer?: (p: Promise<unknown>) => void }): Promise<V1EmdashBridgeResult>;
}

/**
 * Pure outbound URL expander for EmDash `/go`:
 * - Replaces `{click_id}`, `{clickid}`, `{subid}` (case-insensitive & URL-encoded `%7B...%7D`) with `encodeURIComponent(clickId)`.
 * - Does not clobber existing `subid`/`clickid` query params when no macro is present.
 * - Appends `sub1..sub5` from `subIds` only when the target URL does not already carry that key.
 * - Always returns a validated `https:` URL string.
 */
export function expandEmdashGoTargetUrl(targetUrl: string, clickId: string, subIds?: V1EmdashSubIds): string {
  if (!isSafeEmdashTargetUrl(targetUrl)) {
    throw new Error("Invalid EmDash targetUrl");
  }
  const encodedClickId = encodeURIComponent(clickId);
  const replaced = targetUrl.replace(CLICK_ID_MACRO_RE, encodedClickId);
  const parsed = new URL(replaced);
  if (subIds) {
    for (const key of EMDASH_SUB_ID_KEYS) {
      const value = subIds[key];
      if (value && !parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, value);
      }
    }
  }
  const finalUrl = parsed.toString();
  if (!isSafeEmdashTargetUrl(finalUrl)) {
    throw new Error("Expanded EmDash redirectUrl failed safety validation");
  }
  return finalUrl;
}

function scheduleEmdashAttribution(
  env: Env,
  fields: { clickId: string; campaignId: string; offerId: string; flowId: string; landingId: string; sourceId: string },
  defer?: (p: Promise<unknown>) => void,
): boolean {
  if (!env.CLICK_CONTEXT_DO) return false;
  try {
    const record = buildClickAttribution(fields);
    const task = acquireClickAttributionStub(env, record.clickId)
      .then((stub) => writeClickAttribution(stub, record))
      .then((status) => {
        if (status !== "captured") {
          console.warn({ event: "emdash_go_attribution_capture_failed", status });
        }
      })
      .catch(() => {
        /* best-effort attribution write never blocks outbound bridge */
      });
    if (defer) {
      defer(task);
    } else {
      void task;
    }
    return true;
  } catch {
    return false;
  }
}

function buildEmdashSubIds(input: V1EmdashGoInput): [string, string, string, string, string] {
  const s = input.subIds;
  return [s?.sub1 ?? "", s?.sub2 ?? "", s?.sub3 ?? "", input.abExp ?? s?.sub4 ?? "", input.abArm ?? s?.sub5 ?? ""];
}

function buildEmdashContext(input: V1EmdashGoInput): Record<string, unknown> {
  const ctx: Record<string, unknown> = {
    bridge: "emdash_go",
    siteKey: input.siteKey,
    offerSlug: input.offerSlug,
  };
  if (input.placement) ctx.placement = input.placement;
  if (input.emdashPostId) ctx.emdashPostId = input.emdashPostId;
  return ctx;
}

function emitEmdashClickTelemetry(env: Env, input: V1EmdashGoInput, clickId: string, landingId: string): boolean {
  if (!env.CLICK_AE || typeof env.CLICK_AE.writeDataPoint !== "function") return false;
  const visitor = input.visitor;
  const ua = visitor?.userAgent ?? "";
  const referrer = (visitor?.referrer ?? "").replace(/[^\x20-\x7E]/g, "").slice(0, 512);
  const bot = isLikelyBot(ua);
  const subIds = buildEmdashSubIds(input);
  writeClickDataPoint(env.CLICK_AE, {
    campaignId: input.campaignId,
    clickId,
    offerId: input.offerId,
    flowId: input.flowId,
    landingId,
    sourceId: input.sourceId,
    subId: subIds[0],
    country: parseCountry(visitor?.country ?? ""),
    device: bot ? "bot" : parseDevice(ua),
    os: parseOs(ua),
    browser: parseBrowser(ua),
    isBot: bot ? "1" : "0",
    referrer,
    ts: new Date().toISOString(),
    isUnique: 0,
    cost: 0,
    revenue: 0,
    httpStatus: 302,
    outboundAction: "redirect",
    subIds,
    context: buildEmdashContext(input),
  });
  return true;
}

export function createDefaultEmdashBridgePort(env: Env): V1EmdashBridgePort {
  return {
    async issueOutbound(input, ctx) {
      const clickId = input.incomingClickId || crypto.randomUUID();
      const redirectUrl = expandEmdashGoTargetUrl(input.targetUrl, clickId, input.subIds);
      const landingId = input.emdashPostId || input.landingId || "";
      const attributionScheduled = scheduleEmdashAttribution(
        env,
        {
          clickId,
          campaignId: input.campaignId,
          offerId: input.offerId,
          flowId: input.flowId,
          landingId,
          sourceId: input.sourceId,
        },
        ctx.defer,
      );
      const telemetryScheduled = emitEmdashClickTelemetry(env, input, clickId, landingId);
      return {
        clickId,
        redirectUrl,
        sourceId: input.sourceId,
        campaignId: input.campaignId,
        offerId: input.offerId,
        attributionScheduled,
        telemetryScheduled,
      };
    },
  };
}
