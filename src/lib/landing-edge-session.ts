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

/** Records a landing page view (`lp_view`) to CLICK_AE using the prepared edge session. */
export async function recordLandingSessionView(
  env: Env,
  row: Pick<AliasAeContext, "id" | "campaign_id" | "alias">,
  session: LandingEdgeSession,
  variantName: string,
  request: Request | undefined,
): Promise<void> {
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

/** Appends gate and edge session cookies to a Response. */
export function appendSessionCookies(res: Response, cookies: readonly string[], gateCookie?: string): Response {
  if (gateCookie) res.headers.append("Set-Cookie", gateCookie);
  for (const cookie of cookies) res.headers.append("Set-Cookie", cookie);
  return res;
}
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
  gateClickId?: string,
): Promise<string> {
  if (gateClickId) return gateClickId;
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

/** Prepares unified click ID, visitor cookies, and signed CTA token for a hosted landing GET. */
export async function prepareLandingEdgeSession(
  env: Partial<Env> | undefined,
  request: Request | undefined,
  opts: {
    landingId: string;
    campaignId?: string | null;
    offerId?: string | null;
    gateClickId?: string;
  },
): Promise<LandingEdgeSession> {
  const parsedUrl = request ? new URL(request.url) : null;
  const isHttps = parsedUrl ? parsedUrl.protocol === "https:" : true;
  const existingVid = request ? readVisitorIdCookie(request) : null;
  const vid = existingVid ?? newVisitorId();
  const existingAttr = request ? await readVisitorAttrCookie(env, request) : null;

  const fromC = Boolean(opts.gateClickId);
  const clickId = await resolveEdgeClickId(env, request, opts.gateClickId);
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
