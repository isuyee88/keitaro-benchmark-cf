/**
 * @module src/lib/landing-edge-session
 * Prepares edge unified Click ID, host-only `_tc_vid` / `_tc_attr` cookies,
 * signed CTA beacon token, and `<script data-tc-edge="1">` bootstrap injection for hosted landings.
 */
import type { Env } from "../types";
import { newUnifiedClickId } from "../../shared/click-id";
import { stableNetworkSignals } from "./click-id-signals";
import { mintCtaBeaconToken } from "./cta-beacon-token";
import { loadAliasRuntimeSettings, recordAliasClickAe, type AliasAeContext } from "./landing-alias-ae";
import {
  extractEntryAdParams,
  mergeVisitorAttr,
  mintVisitorAttrCookie,
  mintVisitorIdCookie,
  newVisitorId,
  readVisitorAttrCookie,
  readVisitorIdCookie,
  type VisitorAttrPayload,
} from "./visitor-session-cookie";

export interface LandingEdgeSession {
  clickId: string;
  fromC: boolean;
  vid: string;
  attr: VisitorAttrPayload;
  ctaSig: string | null;
  setCookies: string[];
}

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Injects `window.__tcEdge` bootstrap snippet into pages that include our tracking scripts. */
export function injectEdgeBootstrapScript(html: string, clickId: string, ctaSig: string | null): string {
  if (!html.includes("data-tc-smart-tracker") && !html.includes("data-tc-direct-hook")) return html;
  const payload = safeInlineJson({ cid: clickId, ...(ctaSig ? { sig: ctaSig } : {}) });
  const tag = `<script data-tc-edge="1">window.__tcEdge=${payload};</script>`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}\n${tag}`);
  }
  return `${tag}\n${html}`;
}

async function resolveEdgeClickId(
  env: Partial<Env> | undefined,
  request: Request | undefined,
  overrideClickId?: string | null,
): Promise<string> {
  if (overrideClickId) return overrideClickId;
  if (env?.CLICK_ID_FORMAT === "uuid") return crypto.randomUUID();
  const cf = (request as (Request & { cf?: Record<string, unknown> }) | undefined)?.cf;
  return newUnifiedClickId(stableNetworkSignals(cf));
}

async function buildSessionCookies(
  env: Partial<Env> | undefined,
  existingVid: string | null,
  vid: string,
  attr: VisitorAttrPayload,
  isHttps: boolean,
): Promise<string[]> {
  const out: string[] = [];
  if (!existingVid) out.push(mintVisitorIdCookie(vid, isHttps));
  const attrCookie = await mintVisitorAttrCookie(env, attr, isHttps);
  if (attrCookie) out.push(attrCookie);
  return out;
}

function parseEdgeUrlInfo(request: Request | undefined): { parsedUrl: URL | null; isHttps: boolean } {
  if (!request) return { parsedUrl: null, isHttps: true };
  const parsedUrl = new URL(request.url);
  return { parsedUrl, isHttps: parsedUrl.protocol === "https:" };
}

/** Prepares unified click ID, visitor cookies, and signed CTA token for a hosted landing GET. */
export async function prepareLandingEdgeSession(
  env: Partial<Env> | undefined,
  request: Request | undefined,
  opts: {
    landingId: string;
    campaignId?: string | null;
    offerId?: string | null;
    gateClickId?: string;
    overrideClickId?: string | null;
  },
): Promise<LandingEdgeSession> {
  const { parsedUrl, isHttps } = parseEdgeUrlInfo(request);
  const existingVid = request ? readVisitorIdCookie(request) : null;
  const vid = existingVid ?? newVisitorId();
  const existingAttr = request ? await readVisitorAttrCookie(env, request) : null;

  const reusedCClickId = opts.gateClickId || existingAttr?.activeClickId || null;
  const fromC = Boolean(reusedCClickId);
  const clickId = await resolveEdgeClickId(env, request, opts.overrideClickId || reusedCClickId);
  const campaignIdStr = opts.campaignId ? String(opts.campaignId) : undefined;
  const incomingEntry = parsedUrl
    ? extractEntryAdParams(parsedUrl, { landingId: opts.landingId, campaignId: campaignIdStr })
    : null;
  const attr = mergeVisitorAttr(existingAttr, {
    entry: incomingEntry,
    landingId: opts.landingId,
    activeClickId: fromC ? clickId : undefined,
  });

  const ctaSig = await mintCtaBeaconToken(env, {
    clickId,
    campaignId: campaignIdStr ?? attr.entry.campaignId ?? null,
    landingId: opts.landingId,
    offerId: opts.offerId ?? null,
    fromC,
  });
  const setCookies = await buildSessionCookies(env, existingVid, vid, attr, isHttps);
  return { clickId, fromC, vid, attr, ctaSig, setCookies };
}

/** Records a landing page view (`lp_view`) to CLICK_AE using the prepared edge session. */
export async function recordLandingSessionView(
  env: Env,
  row: Pick<AliasAeContext, "id" | "campaign_id" | "alias">,
  session: LandingEdgeSession,
  variantName: string,
  request: Request | undefined,
): Promise<void> {
  if (session.fromC) return;
  const entry = session.attr.entry;
  await recordAliasClickAe(
    env,
    {
      ...row,
      clickId: session.clickId,
      vid: session.vid,
      trail: session.attr.trail.map((h) => h.lid),
      inheritedCampaignId: entry.campaignId,
      inheritedSourceId: entry.sourceId,
      inheritedSubIds: [entry.sub1 ?? "", entry.sub2 ?? "", entry.sub3 ?? ""],
    },
    variantName,
    request,
    loadAliasRuntimeSettings(env),
  );
}

/** Schedules an async task via `defer` (`waitUntil`) when provided, otherwise awaits directly. */
export async function runDeferredOrAwait(task: Promise<unknown>, defer?: (p: Promise<unknown>) => void): Promise<void> {
  if (defer) {
    defer(task.catch(() => undefined));
    return;
  }
  await task.catch(() => undefined);
}

/** Appends gate and edge session cookies to a Response. */
export function appendSessionCookies(res: Response, cookies: readonly string[], gateCookie?: string): Response {
  if (gateCookie) res.headers.append("Set-Cookie", gateCookie);
  for (const cookie of cookies) res.headers.append("Set-Cookie", cookie);
  return res;
}
