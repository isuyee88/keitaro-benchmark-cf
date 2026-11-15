import { INBOUND_PARAMETER_KEYS } from "../../shared/inbound-parameters";
import { CTA_TOKEN_MAX_LENGTH } from "./cta-token";
import { safeIndependentOfferUrl } from "./independent-offer-url";

// #348（A1 差异表 #12）：redirect 类型补 REMOTE/FormSubmit/CURL。
// 口径出处：docs.keitaro.io/en/campaigns-and-streams/redirects.html
// - REMOTE：请求 URL → 取响应体作为下一跳 URL → HTTP 302 到新 URL
// - FormSubmit：输出 method=POST 的 HTML 表单并自动提交
// - CURL：服务端抓取外部页面内容直接输出（无重定向）
// REMOTE/CURL 语义需要服务端 fetch（异步）；点击主链 click.ts 仍调用同步 creator
//（该文件属 sub-347 域禁碰）——同步路径对 remote/curl 保守回落 302 直跳，
// 完整语义见 createOfferResponseAsync，接线后即生效。[design-decision-needed]
export type OfferRedirectType = "301" | "302" | "meta" | "js" | "remote" | "formsubmit" | "curl";

/** Old KV snapshots have no redirectType; keep their HTTP 302 behavior. */
export function normalizeRedirectType(value: unknown): OfferRedirectType {
  return value === "301" ||
    value === "meta" ||
    value === "js" ||
    value === "remote" ||
    value === "formsubmit" ||
    value === "curl"
    ? value
    : "302";
}

function htmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function scriptString(value: string): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/** targetUrl has click attribution applied once; validate old/corrupt KV before browser navigation. */
export function createOfferResponse(targetUrl: string, redirectType: unknown): Response {
  let protocol: string;
  try {
    protocol = new URL(targetUrl).protocol;
  } catch {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  if (protocol !== "https:" && protocol !== "http:") {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const type = normalizeRedirectType(redirectType);
  if (type === "301" || type === "302") {
    return new Response(null, {
      status: type === "301" ? 301 : 302,
      headers: { Location: targetUrl, "Cache-Control": "no-store" },
    });
  }
  // REMOTE/CURL 的服务端 fetch 语义在同步 Response 里无法 await：接线（click.ts 切换
  // createOfferResponseAsync）前回落 302 直跳原目标，语义损失最小且不破坏既有断言。
  if (type === "remote" || type === "curl") {
    return new Response(null, { status: 302, headers: { Location: targetUrl, "Cache-Control": "no-store" } });
  }
  if (type === "formsubmit") {
    return createFormSubmitResponse(targetUrl);
  }

  const attribute = htmlAttribute(targetUrl);
  const navigation =
    type === "meta"
      ? `<meta http-equiv="refresh" content="0;url=${attribute}">`
      : `<script>window.location.replace(${scriptString(targetUrl)});</script>`;
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>Redirecting</title>${navigation}</head><body><a href="${attribute}">Continue</a></body></html>`,
    {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    },
  );
}

const notFoundResponse = (): Response => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

/** FormSubmit（Keitaro redirects.html「FormSubmit」）：输出自动提交的 POST 表单。
 * Offer URL 的 query 参数转隐藏字段（对端按表单字段读取 subid/金额），action 去掉 query。
 * 属性统一走 htmlAttribute 转义，杜绝配置值注入 HTML。 */
function createFormSubmitResponse(targetUrl: string): Response {
  const url = new URL(targetUrl);
  const fields = [...url.searchParams.entries()]
    .map(([name, value]) => `<input type="hidden" name="${htmlAttribute(name)}" value="${htmlAttribute(value)}">`)
    .join("");
  const action = htmlAttribute(`${url.origin}${url.pathname}`);
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>Redirecting</title></head><body onload="document.forms[0].submit()"><form method="POST" action="${action}">${fields}<noscript><button type="submit">Continue</button></noscript></form></body></html>`,
    { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

type FetchLike = (input: string, init?: { redirect?: "follow" | "manual" | "error" }) => Promise<Response>;

/** REMOTE/CURL 的完整服务端语义（Keitaro redirects.html 原文）：
 * - remote：请求 targetUrl，取响应体（trim 后）作为下一跳 URL，302 过去；
 *   解析失败/网络错误回落 302 直跳原目标 [design-decision-needed]（Keitaro 未定义失败分支）。
 * - curl：抓取页面内容 200 直接输出（无重定向）；上游非 2xx 或网络错误 → 404 no-store。
 * 响应体经 text() 读入——上游 content-length 超 4KB 的 REMOTE 响应视为无效（防大包拖垮 Worker）。
 * 点击主链切换本函数前，同步 creator 对 remote/curl 回落 302（见上方注释）。 */
export async function createOfferResponseAsync(
  targetUrl: string,
  redirectType: unknown,
  fetchImpl: FetchLike = fetch,
): Promise<Response> {
  let protocol: string;
  try {
    protocol = new URL(targetUrl).protocol;
  } catch {
    return notFoundResponse();
  }
  if (protocol !== "https:" && protocol !== "http:") return notFoundResponse();
  const type = normalizeRedirectType(redirectType);
  if (type === "remote") {
    let nextUrl: string | null = null;
    try {
      const upstream = await fetchImpl(targetUrl, { redirect: "manual" });
      const length = Number(upstream.headers.get("content-length") ?? "0");
      const text = (await upstream.text()).trim();
      if (!text || text.length > 4096 || (Number.isFinite(length) && length > 4096)) throw new Error("bad remote body");
      const parsed = new URL(text);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("bad remote url");
      nextUrl = parsed.toString();
    } catch {
      // 回落：直跳原目标（已通过 http(s) 校验）
    }
    return new Response(null, {
      status: 302,
      headers: { Location: nextUrl ?? targetUrl, "Cache-Control": "no-store" },
    });
  }
  if (type === "curl") {
    try {
      const upstream = await fetchImpl(targetUrl, { redirect: "manual" });
      if (!upstream.ok) return notFoundResponse();
      const body = await upstream.text();
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": upstream.headers.get("content-type") ?? "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return notFoundResponse();
    }
  }
  return createOfferResponse(targetUrl, redirectType);
}

export type LandingRedirectType = "302" | "meta" | "js" | "double_meta" | "without_referrer";
export const LANDING_REDIRECT_MAX_URL_BYTES = 16384;
const landingEncoder = new TextEncoder();
const landingMacroNames = new Set(INBOUND_PARAMETER_KEYS);
const landingMacro = /\{([a-z][a-z0-9_]*)\}/g;
const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
const invalidLanding = (): never => {
  throw new Error("Invalid Landing redirect");
};
function urlBudget(value: string): void {
  if (landingEncoder.encode(value).length > LANDING_REDIRECT_MAX_URL_BYTES)
    throw new RangeError("Landing redirect URL too long");
}
function canonicalAudience(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.origin === value && (url.protocol === "https:" || (url.protocol === "http:" && loopback.has(url.hostname)))
    );
  } catch {
    return false;
  }
}
function externalDestination(value: string, audience: string): URL {
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f\\]/u.test(value) ||
    !canonicalAudience(audience) ||
    !safeIndependentOfferUrl(value, audience)
  )
    invalidLanding();
  const url = new URL(value);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback.has(url.hostname))) invalidLanding();
  return url;
}
function continuationKeys(url: URL): string[] {
  return [...url.searchParams.keys()].filter((key) => key.toLowerCase() === "_cta");
}
function checkedTemplate(value: string, audience: string): void {
  if (typeof value !== "string" || landingEncoder.encode(value).length > 8192) invalidLanding();
  const authority = /^[a-z]+:\/\/([^/?#]*)/i.exec(value)?.[1];
  if (!authority || /[{}]/.test(authority)) invalidLanding();
  const replaced = value.replace(landingMacro, (_placeholder, name: string) => {
    if (!landingMacroNames.has(name)) invalidLanding();
    return "x";
  });
  if (/[{}]/.test(replaced)) invalidLanding();
  const original = externalDestination(value, audience);
  if (continuationKeys(original).length || [...original.searchParams.keys()].some((key) => /[{}]/.test(key)))
    invalidLanding();
  const reserved = externalDestination(replaced, audience);
  reserved.searchParams.append("_cta", "x".repeat(CTA_TOKEN_MAX_LENGTH));
  urlBudget(reserved.toString());
}
/** Configuration validation reserves the entire capability; runtime rechecks expanded values. */
export function isLandingRedirectTemplate(template: string, audience: string): boolean {
  try {
    checkedTemplate(template, audience);
    return true;
  } catch {
    return false;
  }
}
function checkedExternalToken(token: string): void {
  // Authentication is mandatory at the runtime boundary. This helper only checks transport shape.
  if (
    typeof token !== "string" ||
    token.length > CTA_TOKEN_MAX_LENGTH ||
    !/^cte2\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/.test(token)
  )
    invalidLanding();
  if (token.split(".")[2].length % 4 === 1) invalidLanding();
}
/** Only authenticated normalized macros enter this builder; no raw CTA query is forwarded. */
export function buildLandingRedirectUrl(
  template: string,
  externalToken: string,
  audience: string,
  macros: Readonly<Record<string, string>> = {},
): string {
  checkedTemplate(template, audience);
  checkedExternalToken(externalToken);
  const entries = Object.entries(macros);
  if (
    entries.some(([name, value]) => !landingMacroNames.has(name) || typeof value !== "string" || value.length > 512) ||
    landingEncoder.encode(JSON.stringify(macros)).length > 4096
  )
    invalidLanding();
  let expanded: string;
  try {
    expanded = template.replace(landingMacro, (_placeholder, name: string) => encodeURIComponent(macros[name] ?? ""));
  } catch {
    return invalidLanding();
  }
  const url = externalDestination(expanded, audience);
  if (continuationKeys(url).length) invalidLanding();
  url.searchParams.append("_cta", externalToken);
  const result = url.toString();
  urlBudget(result);
  return result;
}

/** The double-meta bridge is read-only and must never invoke entry allocation or accounting. */
export function createLandingRedirectResponse(
  targetUrl: string,
  type: LandingRedirectType,
  audience: string,
  externalToken: string,
  phase: "entry" | "bridge" = "entry",
): Response {
  if (
    !["302", "meta", "js", "double_meta", "without_referrer"].includes(type) ||
    (phase !== "entry" && phase !== "bridge") ||
    (phase === "bridge" && type !== "double_meta")
  )
    invalidLanding();
  checkedExternalToken(externalToken);
  const target = externalDestination(targetUrl, audience);
  if (continuationKeys(target).length !== 1 || target.searchParams.get("_cta") !== externalToken) invalidLanding();
  urlBudget(targetUrl);
  const headers = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
  if (type === "302") return new Response(null, { status: 302, headers: { ...headers, Location: targetUrl } });
  const destination =
    type === "double_meta" && phase === "entry" ? `${audience}/lp-redirect/${externalToken}` : targetUrl;
  urlBudget(destination);
  const attribute = htmlAttribute(destination);
  const navigation =
    type === "js"
      ? `<script>window.location.replace(${scriptString(destination)});</script>`
      : `<meta http-equiv="refresh" content="0;url=${attribute}">`;
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Redirecting</title>${navigation}</head><body><a href="${attribute}" rel="noreferrer noopener">Continue</a></body></html>`,
    { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } },
  );
}
