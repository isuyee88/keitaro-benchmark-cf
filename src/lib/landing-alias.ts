/**
 * landing-alias.ts —— 着陆页自定义 URL 别名 & 独立绑定域名解析与交付。
 *
 * 支持两种入口访问绑定了 alias 的着陆页：
 * 1. `GET /lp/<alias>`（任何域名下直达）；
 * 2. `GET /<alias>`（当请求 Host 为已登记域名且命中该域名下 `domain_id` 匹配的着陆页，
 *    或命中未限定域名的全局 `alias` 着陆页时，在 `host-policy` 兜底前优先响应）。
 *
 * 交付策略（按 `landings.type` 复用现有逻辑）：
 * - `local`：经 `renderLandingForDirectVisit()` 渲染 —— 展开 Offer 宏，并把 CTA 的 `{offer}`
 *   占位重写为所属 Campaign 的公开点击入口 `/c/<campaignId>`（携带入站 query）；
 *   未关联 Campaign 时中和 CTA（不生成破损链接、也不吐字面量 `{offer}`）；
 * - `redirect`：按 `redirect_type`（`302` / `meta` / `js` / `without_referrer` / `middleware`）跳转目标 `url`；
 * - `action`：直接执行 `show_404` / `do_nothing` / `show_html` / `show_text`。
 */
import { escapeHtmlAttribute, escapeJavaScriptString } from "./output-escaping";
import type { Env } from "../types";
import { queryAll } from "../infra/db";
import { buildMiddlewareRedirectUrl } from "./redirection-middleware";
import { loadRuntimeSettings } from "./runtime-settings";
import { parseFlowFilters } from "../../shared/flow-filters";
import {
  fnv1aUnitHash,
  parseLandingRoutingRules,
  pickWeightedVariant,
  type LandingVariant,
} from "../../shared/landing-routing-runtime";
import { extractOfferIdsFromHtml, inlineOfferPlaceholders, loadOfferConfigsByIds } from "./landing-offer-inline";
import { injectLandingRenderHooks } from "./landing-render-hooks";
import { isProbeAllowedUrl } from "./offer-link-probe";
import { evaluateFlowFilters } from "./flow-filter-runtime";
import { normalizeClickInput } from "./click-input";
import { resolveCampaignDefaultOfferId, resolveLandingDirectTarget } from "./landing-site/direct-target";
import {
  appendSessionCookies,
  injectEdgeBootstrapScript,
  prepareLandingEdgeSession,
  recordLandingSessionView,
  runDeferredOrAwait,
} from "./landing-edge-session";
import { renderLandingForDirectVisit } from "./landing-site/direct-render";
import { evaluateLandingGate } from "./landing-hmac-gate";
import { isValidLandingAlias, resolveLandingByAlias } from "./landing-alias-lookup";

export { isValidLandingAlias, resolveLandingByAlias };
import { CACHE_L0_MAX_ENTRIES, TieredCache } from "./tiered-cache";

export interface LandingAliasRow {
  id: number | string;
  campaign_id?: string | null;
  name: string;
  type: string;
  html: string | null;
  url: string | null;
  redirect_type: string | null;
  action_type: string | null;
  action_payload: string | null;
  domain_id: string | null;
  alias: string | null;
  routing_rules?: string | null;
  gate_enabled?: number | null;
  gate_mode?: string | null;
  gate_block_action?: string | null;
  gate_fallback_url?: string | null;
  gate_safe_html?: string | null;
  gate_ttl_seconds?: number | null;
  state: string;
}

const ALIAS_INDEX_MEMO_TTL_MS = 60_000;
const ALIAS_INDEX_KV_TTL_SEC = 300;
const aliasIndexKey = (host: string) => `landing-aliases:v1:${host.toLowerCase().trim() || "_global"}`;
const aliasIndexL0 = new WeakMap<object, TieredCache<string, ReadonlySet<string>>>();

type AliasIndexKv = {
  get(key: string, opts?: unknown): Promise<string | null>;
  put(key: string, value: string, opts?: unknown): Promise<void>;
  delete(key: string): Promise<void>;
};

function getAliasIndexCache(kv: object): TieredCache<string, ReadonlySet<string>> {
  let store = aliasIndexL0.get(kv);
  if (!store) {
    store = new TieredCache({ ttlMs: ALIAS_INDEX_MEMO_TTL_MS, maxEntries: CACHE_L0_MAX_ENTRIES });
    aliasIndexL0.set(kv, store);
  }
  return store;
}

// `isValidLandingAlias` & `resolveLandingByAlias` live in `./landing-alias-lookup` (re-exported above).

/** 主动失效域名有效别名索引（Landing 创建/编辑/归档/删除或域变更时调用）。 */
export async function invalidateLandingAliasIndex(env: Env, host?: string | null): Promise<void> {
  const kv = (env.DOMAIN_CONFIG_CACHE as unknown as AliasIndexKv | undefined) ?? null;
  if (!kv) return;
  const cache = aliasIndexL0.get(kv);
  if (!host) {
    cache?.invalidateAll();
    return;
  }
  const key = aliasIndexKey(host);
  cache?.invalidate(key);
  if (typeof kv.delete === "function") {
    try {
      await kv.delete(key);
    } catch {
      /* 缓存失效失败不阻塞写请求 */
    }
  }
}

/**
 * 加载某 Host 下所有有效着陆页 alias 集合（绑定该 Host 的 + 全局未绑定域名的）。
 * 未命中 alias 时由调用方直接 O(1) 返回 null，避免随机 404 扫描穿透 D1。
 */
export async function loadActiveAliasesForHostCached(env: Env, host: string): Promise<ReadonlySet<string> | null> {
  if (!env.DB) return null;
  const kv = (env.DOMAIN_CONFIG_CACHE as unknown as AliasIndexKv | undefined) ?? null;
  const cleanHost = host.toLowerCase().trim();

  const loadFromDb = async (): Promise<ReadonlySet<string>> => {
    const rows = await queryAll<{ alias: string }>(
      env.DB,
      `SELECT DISTINCT l.alias
         FROM landings l
         LEFT JOIN domains d
           ON CAST(d.id AS TEXT) = CAST(l.domain_id AS TEXT) AND d.archived_at IS NULL
        WHERE l.alias IS NOT NULL AND l.alias != ''
          AND l.state = 'active' AND l.archived_at IS NULL
          AND (l.domain_id IS NULL OR l.domain_id = '' OR d.hostname = ?)`,
      [cleanHost],
    );
    return new Set(rows.map((r) => r.alias));
  };

  if (!kv) return loadFromDb();
  const key = aliasIndexKey(cleanHost);
  return getAliasIndexCache(kv).get(key, async () => {
    try {
      const hit = await kv.get(key, { cacheTtl: ALIAS_INDEX_KV_TTL_SEC });
      if (hit !== null && hit !== undefined) {
        const parsed = JSON.parse(hit) as unknown;
        if (Array.isArray(parsed)) return new Set(parsed.filter((x): x is string => typeof x === "string"));
      }
    } catch {
      /* 缓存故障回退 D1 */
    }
    const set = await loadFromDb();
    try {
      await kv.put(key, JSON.stringify([...set]), { expirationTtl: ALIAS_INDEX_KV_TTL_SEC });
    } catch {
      /* 写缓存失败不影响本次请求 */
    }
    return set;
  });
}

// `resolveLandingByAlias` is re-exported from `./landing-alias-lookup`.

function escapeHtmlAttr(value: string): string {
  return escapeHtmlAttribute(value);
}

function escapeScriptString(value: string): string {
  return escapeJavaScriptString(value);
}

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
} as const;

async function deliverActionLanding(row: LandingAliasRow): Promise<Response> {
  const action = row.action_type ?? "";
  if (action === "show_404") {
    return new Response(JSON.stringify({ ok: false, status: 404 }), {
      status: 404,
      headers: { ...NO_STORE_HEADERS, "Content-Type": "application/json; charset=utf-8" },
    });
  }
  if (action === "do_nothing") {
    return new Response(null, { status: 200, headers: NO_STORE_HEADERS });
  }
  if (action === "show_html") {
    return new Response(row.action_payload ?? "", {
      status: 200,
      headers: { ...NO_STORE_HEADERS, "Content-Type": "text/html; charset=utf-8" },
    });
  }
  return new Response(row.action_payload ?? "", {
    status: 200,
    headers: { ...NO_STORE_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
  });
}

async function deliverRedirectLanding(env: Env, row: LandingAliasRow): Promise<Response> {
  const targetUrl = row.url ?? "";
  if (!targetUrl) return new Response(null, { status: 404, headers: NO_STORE_HEADERS });
  const rtype = row.redirect_type || "302";
  if (rtype === "302") {
    return new Response(null, { status: 302, headers: { ...NO_STORE_HEADERS, Location: targetUrl } });
  }
  if (rtype === "middleware") {
    const rt = await loadRuntimeSettings(env).catch(() => null);
    const mw = buildMiddlewareRedirectUrl(rt?.main?.redirectionMiddlewareUrl ?? "", targetUrl);
    if (mw) return new Response(null, { status: 302, headers: { ...NO_STORE_HEADERS, Location: mw } });
  }
  const attr = escapeHtmlAttr(targetUrl);
  const nav =
    rtype === "js"
      ? `<script>window.location.replace(${escapeScriptString(targetUrl)});</script>`
      : `<meta http-equiv="refresh" content="0;url=${attr}">`;
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Redirecting</title>${nav}</head><body><a href="${attr}" rel="noreferrer noopener">Continue</a></body></html>`,
    { status: 200, headers: { ...NO_STORE_HEADERS, "Content-Type": "text/html; charset=utf-8" } },
  );
}

function buildNormalizedAliasInput(request: Request) {
  const cf = (request as Request & { cf?: Record<string, unknown> }).cf;
  const countryFallback = request.headers.get("cf-ipcountry") ?? undefined;
  return normalizeClickInput({
    url: new URL(request.url),
    headers: request.headers,
    cf: cf ?? (countryFallback ? { country: countryFallback } : undefined),
  });
}

function ruleMatchesRequest(
  filtersJson: string | null | undefined,
  normalized: ReturnType<typeof normalizeClickInput>,
): boolean {
  if (!filtersJson) return true;
  const parsed = parseFlowFilters(filtersJson);
  return parsed.ok && evaluateFlowFilters(parsed.config, normalized).state === "match";
}

function resolveVariantOverride(
  row: LandingAliasRow,
  request: Request | undefined,
  rand?: number,
): {
  effective: LandingAliasRow;
  matchedRuleName: string | null;
  variantName: string;
  offerIdOverride?: string | null;
  hideRefererOverride?: boolean;
} {
  if (!row.routing_rules || !request) return { effective: row, matchedRuleName: null, variantName: "default" };
  const rules = parseLandingRoutingRules(row.routing_rules).filter((r) => r.enabled);
  if (!rules.length) return { effective: row, matchedRuleName: null, variantName: "default" };
  const normalized = buildNormalizedAliasInput(request);
  const seed = `${request.headers.get("cf-connecting-ip") ?? ""}|${request.headers.get("user-agent") ?? ""}|${row.id}`;
  const unitRand = rand ?? fnv1aUnitHash(seed);
  for (const rule of rules) {
    if (!ruleMatchesRequest(rule.filters, normalized)) continue;
    const chosen: LandingVariant | null = pickWeightedVariant(rule.variants, unitRand);
    if (!chosen) continue;
    return {
      effective: {
        ...row,
        type: chosen.type,
        html: chosen.html,
        url: chosen.url,
        redirect_type: chosen.redirect_type,
        action_type: chosen.action_type,
        action_payload: chosen.action_payload,
      },
      matchedRuleName: rule.name,
      variantName: chosen.name || chosen.id,
      offerIdOverride: chosen.offer_id,
      hideRefererOverride: chosen.hide_referer,
    };
  }
  return { effective: row, matchedRuleName: null, variantName: "default" };
}

async function fetchPreloadHtml(url: string): Promise<string | null> {
  if (!isProbeAllowedUrl(url)) return null;
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(4000),
      headers: { Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8" },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

/** 仅评估与预览（不写 AE、不触发外发副作用），供 Traffic Simulator 调用。 */
export function simulateLandingByAlias(
  row: LandingAliasRow,
  request: Request,
  rand?: number,
): {
  matchedRuleName: string | null;
  variantName: string;
  deliveryType: string;
  targetUrl: string | null;
  actionType: string | null;
  htmlPreview: string | null;
} {
  const { effective, matchedRuleName, variantName } = resolveVariantOverride(row, request, rand);
  return {
    matchedRuleName,
    variantName,
    deliveryType: effective.type,
    targetUrl: effective.url ?? null,
    actionType: effective.action_type ?? null,
    htmlPreview: effective.html ? effective.html.slice(0, 500) : null,
  };
}

/** 渲染通过独立域名 + URL 别名命中的着陆页响应（支持内置条件分流 + A/B 变体 + AE 点击统计）。 */
async function resolveAliasOfferContext(
  env: Env,
  effective: LandingAliasRow,
  rawHtml: string,
  offerIdOverride: string | null | undefined,
) {
  const target = await resolveLandingDirectTarget(env.DB, { campaignId: effective.campaign_id }).catch(() => null);
  const referencedIds = extractOfferIdsFromHtml(rawHtml);
  const explicitOfferId = offerIdOverride && offerIdOverride !== "__none__" ? offerIdOverride : null;
  const defaultOfferId =
    offerIdOverride === "__none__" || explicitOfferId
      ? null
      : await resolveCampaignDefaultOfferId(env.DB, target?.campaignId).catch(() => null);
  const primaryId =
    offerIdOverride === "__none__" ? null : (explicitOfferId ?? defaultOfferId ?? referencedIds[0] ?? null);
  const allOfferIds = [...new Set([...referencedIds, ...(primaryId ? [primaryId] : [])])];
  const offerMap = await loadOfferConfigsByIds(env.DOMAIN_CONFIG_CACHE, env.DB, allOfferIds);
  return {
    target,
    offerMap,
    effectiveOffer: primaryId ? (offerMap.get(primaryId) ?? null) : null,
  };
}

function buildRenderHookOptions(
  effectiveOffer: Awaited<ReturnType<typeof resolveAliasOfferContext>>["effectiveOffer"],
  campaignId: string | null | undefined,
  landingId: string,
  hideRefererOverride: boolean | undefined,
) {
  const probe = effectiveOffer
    ? {
        firstHopDomain: effectiveOffer.probeFirstHopDomain,
        lastHopDomain: effectiveOffer.probeLastHopDomain,
        intermediateDomains: effectiveOffer.probeIntermediateDomains,
      }
    : undefined;
  const beacon =
    effectiveOffer && effectiveOffer.outboundMode !== "redirect_302"
      ? {
          beaconUrl: "/cta/beacon",
          offerId: effectiveOffer.offerId,
          campaignId: campaignId ?? undefined,
          landingId,
        }
      : undefined;
  return {
    probe,
    hideReferer: hideRefererOverride ?? Boolean(effectiveOffer?.hideReferer),
    beacon,
  };
}

function isNonHtmlLanding(effective: LandingAliasRow): boolean {
  return effective.type === "action" || effective.type === "redirect";
}

function shouldRecordAliasClick(effective: LandingAliasRow): boolean {
  return (
    effective.type !== "action" || (effective.action_type !== "show_404" && effective.action_type !== "do_nothing")
  );
}

async function loadEffectiveHtml(effective: LandingAliasRow): Promise<string | null> {
  if (isNonHtmlLanding(effective)) return "";
  return effective.type === "preload" && effective.url ? fetchPreloadHtml(effective.url) : (effective.html ?? "");
}

function extractReqHostAndSearch(request: Request | undefined): { host: string | null; search: string } {
  if (!request) return { host: null, search: "" };
  const parsed = new URL(request.url);
  return { host: request.headers.get("host") ?? parsed.hostname, search: parsed.search };
}

function explicitOfferOverride(value: string | null | undefined): string | null {
  return value && value !== "__none__" ? value : null;
}

async function deliverNonHtmlLanding(env: Env, effective: LandingAliasRow): Promise<Response> {
  return effective.type === "action" ? deliverActionLanding(effective) : deliverRedirectLanding(env, effective);
}

function renderAliasHtmlResponse(
  rawHtml: string,
  request: Request | undefined,
  rowId: string,
  offerCtx: Awaited<ReturnType<typeof resolveAliasOfferContext>>,
  session: { clickId: string; ctaSig: string | null },
  hideRefererOverride: boolean | undefined,
): Response {
  const { host, search } = extractReqHostAndSearch(request);
  const campaignId = offerCtx.target?.campaignId ?? null;
  const hooks = buildRenderHookOptions(offerCtx.effectiveOffer, campaignId, rowId, hideRefererOverride);
  return renderLandingForDirectVisit(rawHtml, {
    campaignId,
    search,
    host,
    offer: offerCtx.target?.offer ?? null,
    transformHtml: (html) =>
      injectEdgeBootstrapScript(
        injectLandingRenderHooks(inlineOfferPlaceholders(html, offerCtx.offerMap), hooks),
        session.clickId,
        session.ctaSig,
      ),
  });
}

export async function deliverLandingByAlias(
  env: Env,
  row: LandingAliasRow,
  request?: Request,
  rand?: number,
  defer?: (p: Promise<unknown>) => void,
): Promise<Response> {
  const gate = await evaluateLandingGate(env, { ...row, landingId: String(row.id) }, request);
  if (!gate.allow) return gate.response;
  const { effective, variantName, offerIdOverride, hideRefererOverride } = resolveVariantOverride(row, request, rand);
  const rawHtml = await loadEffectiveHtml(effective);
  if (rawHtml === null) {
    return new Response("Preload upstream unavailable", { status: 502, headers: NO_STORE_HEADERS });
  }
  const offerCtx = isNonHtmlLanding(effective)
    ? null
    : await resolveAliasOfferContext(env, effective, rawHtml, offerIdOverride);
  const session = await prepareLandingEdgeSession(env, request, {
    landingId: String(row.id),
    campaignId: offerCtx?.target?.campaignId ?? effective.campaign_id,
    offerId: offerCtx?.effectiveOffer?.offerId ?? explicitOfferOverride(offerIdOverride),
    gateClickId: gate.clickId,
  });
  if (shouldRecordAliasClick(effective)) {
    await runDeferredOrAwait(recordLandingSessionView(env, row, session, variantName, request), defer);
  }
  const res = offerCtx
    ? renderAliasHtmlResponse(rawHtml, request, String(row.id), offerCtx, session, hideRefererOverride)
    : await deliverNonHtmlLanding(env, effective);
  return appendSessionCookies(res, session.setCookies, gate.setCookie);
}
