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
import type { Env } from "../types";
import { queryOne } from "../infra/db";
import { buildMiddlewareRedirectUrl } from "./redirection-middleware";
import { isConfiguredBot, loadRuntimeSettings, type RuntimeSettings } from "./runtime-settings";
import { parseFlowFilters } from "../../shared/flow-filters";
import { parseLandingRoutingRules, pickWeightedVariant, type LandingVariant } from "../../shared/landing-routing";
import { evaluateFlowFilters } from "./flow-filter-runtime";
import { normalizeClickInput } from "./click-input";
import { writeClickDataPoint } from "./ae";
import { extractDimensions, isLikelyBot } from "./dimensions";
import { resolveLandingDirectTarget } from "./landing-site/direct-target";
import { renderLandingForDirectVisit } from "./landing-site/direct-render";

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
  state: string;
}

const ALIAS_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export function isValidLandingAlias(raw: string): boolean {
  return ALIAS_PATTERN.test(raw);
}

/** 按请求 Host 与 alias 解析激活态着陆页（绑定当前域名的记录优先，其次全局未绑定域名的 alias）。 */
export async function resolveLandingByAlias(
  db: D1Database | undefined,
  alias: string,
  host: string,
): Promise<LandingAliasRow | null> {
  if (!db || !isValidLandingAlias(alias)) return null;
  const cleanHost = host.toLowerCase().trim();
  if (cleanHost) {
    const domainBound = await queryOne<LandingAliasRow>(
      db,
      `SELECT l.id, l.campaign_id, l.name, l.type, l.html, l.url, l.redirect_type, l.action_type, l.action_payload, l.domain_id, l.alias, l.routing_rules, l.state
         FROM landings l
         JOIN domains d ON CAST(d.id AS TEXT) = CAST(l.domain_id AS TEXT)
        WHERE l.alias = ? AND l.state = 'active' AND l.archived_at IS NULL
          AND d.hostname = ? AND d.archived_at IS NULL
        LIMIT 1`,
      [alias, cleanHost],
    );
    if (domainBound) return domainBound;
  }
  return queryOne<LandingAliasRow>(
    db,
    `SELECT id, campaign_id, name, type, html, url, redirect_type, action_type, action_payload, domain_id, alias, routing_rules, state
       FROM landings
      WHERE alias = ? AND (domain_id IS NULL OR domain_id = '')
        AND state = 'active' AND archived_at IS NULL
      LIMIT 1`,
    [alias],
  );
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeScriptString(value: string): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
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

function resolveVariantOverride(
  row: LandingAliasRow,
  request: Request | undefined,
  rand?: number,
): { effective: LandingAliasRow; variantName: string } {
  if (!row.routing_rules || !request) return { effective: row, variantName: "default" };
  const rules = parseLandingRoutingRules(row.routing_rules).filter((r) => r.enabled);
  if (!rules.length) return { effective: row, variantName: "default" };
  const cf = (request as Request & { cf?: Record<string, unknown> }).cf;
  const countryFallback = request.headers.get("cf-ipcountry") ?? undefined;
  const normalized = normalizeClickInput({
    url: new URL(request.url),
    headers: request.headers,
    cf: cf ?? (countryFallback ? { country: countryFallback } : undefined),
  });
  for (const rule of rules) {
    if (rule.filters) {
      const parsed = parseFlowFilters(rule.filters);
      if (!parsed.ok) continue;
      const evalResult = evaluateFlowFilters(parsed.config, normalized);
      if (evalResult.state !== "match") continue;
    }
    const chosen: LandingVariant | null = pickWeightedVariant(rule.variants, rand);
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
      variantName: chosen.name || chosen.id,
    };
  }
  return { effective: row, variantName: "default" };
}

function queryParam(url: URL, ...keys: string[]): string {
  for (const key of keys) {
    const val = url.searchParams.get(key);
    if (val) return val;
  }
  return "";
}

async function loadAliasRuntimeSettings(env: Env): Promise<RuntimeSettings | null> {
  if (env.DOMAIN_CONFIG_CACHE) {
    const cached = await loadRuntimeSettings(env).catch(() => null);
    if (cached) return cached;
  }
  return null;
}

async function resolveAllowCollectingData(env: Env, runtime: RuntimeSettings | null): Promise<boolean> {
  if (env.DB) {
    const row = await queryOne<{ value: string }>(env.DB, "SELECT value FROM app_settings WHERE key = 'privacy'").catch(
      () => null,
    );
    if (row?.value) {
      try {
        const parsed = JSON.parse(row.value) as { allowCollectingData?: unknown };
        if (typeof parsed?.allowCollectingData === "boolean") {
          return parsed.allowCollectingData;
        }
      } catch {
        // Malformed stored privacy row falls back to runtime settings/default.
      }
    }
  }
  return runtime?.privacy.allowCollectingData ?? true;
}

function buildAliasClickRow(
  row: LandingAliasRow,
  variantName: string,
  request: Request,
  runtime: RuntimeSettings | null,
) {
  const parsedUrl = new URL(request.url);
  const cf = (request as Request & { cf?: Record<string, unknown> }).cf;
  const ua = request.headers.get("user-agent") ?? "";
  const ip = request.headers.get("cf-connecting-ip") ?? "";
  const referrer = request.headers.get("referer") ?? "";
  const countryRaw = (cf?.country as string | undefined) ?? request.headers.get("cf-ipcountry") ?? "";
  const dims = extractDimensions(ua, countryRaw, parsedUrl, referrer);
  const isBot = isLikelyBot(ua) || (runtime ? isConfiguredBot(ua, ip, runtime) : false);
  const subId1 = queryParam(parsedUrl, "sub_id_1", "sub1");
  const subId2 = queryParam(parsedUrl, "sub_id_2", "sub2");
  const subId3 = queryParam(parsedUrl, "sub_id_3", "sub3");
  return {
    campaignId: row.campaign_id ? String(row.campaign_id) : "0",
    clickId: `direct:${crypto.randomUUID()}`,
    offerId: "",
    flowId: "",
    landingId: String(row.id),
    sourceId: queryParam(parsedUrl, "source"),
    subId: subId1,
    country: dims.country,
    device: isBot ? "bot" : dims.device,
    os: dims.os,
    browser: dims.browser,
    isBot: isBot ? "1" : "0",
    referrer: dims.referrer,
    ts: new Date().toISOString(),
    // 直访无点击上下文与 DO 判重，不得伪造 isUnique=1；显式标为 0 并注明 attribution="none"。
    isUnique: 0,
    cost: 0,
    revenue: 0,
    subIds: [subId1, subId2, subId3, "", variantName],
    requestContext: {
      path: parsedUrl.pathname,
      attribution: "none",
      ...(row.alias ? { landingAlias: row.alias } : {}),
    },
  };
}

async function recordAliasClickAe(
  env: Env,
  row: LandingAliasRow,
  variantName: string,
  request: Request | undefined,
  runtimePromise: Promise<RuntimeSettings | null>,
): Promise<void> {
  if (!env.CLICK_AE || !request) return;
  try {
    const runtime = await runtimePromise;
    if (!(await resolveAllowCollectingData(env, runtime))) return;
    writeClickDataPoint(env.CLICK_AE, buildAliasClickRow(row, variantName, request, runtime));
  } catch {
    /* AE 写入异常不阻塞着陆页交付 */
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
  const { effective, variantName } = resolveVariantOverride(row, request, rand);
  let matchedRuleName: string | null = null;
  if (row.routing_rules) {
    const rules = parseLandingRoutingRules(row.routing_rules).filter((r) => r.enabled);
    const cf = (request as Request & { cf?: Record<string, unknown> }).cf;
    const countryFallback = request.headers.get("cf-ipcountry") ?? undefined;
    const normalized = normalizeClickInput({
      url: new URL(request.url),
      headers: request.headers,
      cf: cf ?? (countryFallback ? { country: countryFallback } : undefined),
    });
    for (const rule of rules) {
      if (rule.filters) {
        const parsed = parseFlowFilters(rule.filters);
        if (!parsed.ok || evaluateFlowFilters(parsed.config, normalized).state !== "match") continue;
      }
      matchedRuleName = rule.name;
      break;
    }
  }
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
export async function deliverLandingByAlias(
  env: Env,
  row: LandingAliasRow,
  request?: Request,
  rand?: number,
): Promise<Response> {
  const { effective, variantName } = resolveVariantOverride(row, request, rand);
  const shouldRecord =
    effective.type !== "action" || (effective.action_type !== "show_404" && effective.action_type !== "do_nothing");
  if (shouldRecord) {
    await recordAliasClickAe(env, row, variantName, request, loadAliasRuntimeSettings(env));
  }
  if (effective.type === "action") return deliverActionLanding(effective);
  if (effective.type === "redirect") return deliverRedirectLanding(env, effective);
  // #1194 P0-4：local LP 直访必须走统一渲染器 —— CTA 指向所属 Campaign 的 /c/<id>（保留入站 query），
  // 否则发布契约强制的 `<a href="{offer}">` 会以字面量交付给访客（零转化零归因）。
  // 无 Campaign 归属时返回空目标（不触库），由渲染器给出「明确未配置」而不是破损链接。
  const target = await resolveLandingDirectTarget(env.DB, { campaignId: effective.campaign_id }).catch(() => null);
  return renderLandingForDirectVisit(effective.html ?? "", {
    campaignId: target?.campaignId ?? null,
    search: request ? new URL(request.url).search : "",
    offer: target?.offer ?? null,
  });
}
