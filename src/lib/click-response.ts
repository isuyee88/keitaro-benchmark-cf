import { INBOUND_PARAMETER_KEYS } from "../../shared/inbound-parameters";
import { CTA_TOKEN_MAX_LENGTH } from "./cta-token";
import { buildMiddlewareRedirectUrl } from "./redirection-middleware";
import { safeIndependentOfferUrl } from "./independent-offer-url";
import * as ipaddr from "ipaddr.js";

// #348（A1 差异表 #12）：redirect 类型补 REMOTE/FormSubmit/CURL。
// 口径出处：docs.keitaro.io/en/campaigns-and-streams/redirects.html
// - REMOTE：请求 URL → 取响应体作为下一跳 URL → HTTP 302 到新 URL
// - FormSubmit：输出 method=POST 的 HTML 表单并自动提交
// - CURL：服务端抓取外部页面内容直接输出（无重定向）
// REMOTE/CURL 语义需要服务端 fetch；点击主链已切换到 createOfferResponseAsync（#108）。
// 同步 creator 仍保留给旧调用点/快照兼容：对 remote/curl 保守回落 302 直跳。
export type OfferRedirectType = "301" | "302" | "meta" | "js" | "remote" | "formsubmit" | "curl";

/** 服务端可抓取目标（#108 SSRF 守卫）：必须是公网 http(s) 地址。
 *  IP 字面量经 ipaddr.js 分类，回环/私网/链路本地/ULA/CGNAT 等一律拒绝；
 *  主机名无法在 Workers 内解析 DNS，仅按可判定形式放行 —— 解析到内网的情形不在本守卫
 *  覆盖范围（真实 DNS 行为缺口如实记账）。 */
export function isPublicHttpUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const ipLiteral = /^[0-9a-f:.]+$/.test(bare) && (bare.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bare));
  if (!ipLiteral) return true;
  try {
    let address: ipaddr.IPv4 | ipaddr.IPv6 = ipaddr.parse(bare);
    if (address.kind() === "ipv6") {
      const v6 = address as ipaddr.IPv6;
      if (v6.isIPv4MappedAddress()) address = v6.toIPv4Address();
    }
    return address.range() === "unicast";
  } catch {
    return false;
  }
}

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
  // REMOTE/CURL 的服务端 fetch 语义在同步 Response 里无法 await；点击主链已切换
  // createOfferResponseAsync（#108），此处保留给旧调用点/快照兼容：回落 302 直跳原目标。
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

const UPSTREAM_FETCH_TIMEOUT_MS = 5_000;
/** #1187 F7：REMOTE 只接受下一跳 URL；CURL 代理页面内容设 512 KiB 上限，避免无界 body 撑爆 Worker。 */
const REMOTE_BODY_MAX_BYTES = 4096;
const CURL_BODY_MAX_BYTES = 512 * 1024;
const textEncoder = new TextEncoder();

type FetchLike = (
  input: string,
  init?: { redirect?: "follow" | "manual" | "error"; signal?: AbortSignal },
) => Promise<Response>;

/** 上游抓取的有界超时信号；调用方必须在 finally 中 dispose 以清理计时器。 */
function upstreamTimeout(): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_FETCH_TIMEOUT_MS);
  return { signal: controller.signal, dispose: () => clearTimeout(timer) };
}

/**
 * 有界读取上游响应体（#1187 F7）：先看 content-length 快速拒绝，再流式累计字节数；
 * 超限时取消读取并返回 null——绝不把无界 body 完整读入内存。
 */
async function readUpstreamText(response: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) {
    const text = await response.text();
    return textEncoder.encode(text).byteLength > maxBytes ? null : text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } catch {
    return null;
  }
}

/** REMOTE/CURL 的完整服务端语义（Keitaro redirects.html 原文），点击主链已接线（#108）：
 * - remote：请求 targetUrl，取响应体（trim 后）作为下一跳 URL，302 过去；
 *   解析失败/网络错误回落 302 直跳原目标（Keitaro 未定义失败分支，回落为现状决策）。
 * - curl：抓取页面内容 200 直接输出（无重定向）；上游非 2xx 或网络错误 → 404 no-store。
 * 响应体经 text() 读入——上游 content-length 超 4KB 的 REMOTE 响应视为无效（防大包拖垮 Worker）。 */
async function resolveRemoteOfferResponse(targetUrl: string, fetchImpl: FetchLike): Promise<Response> {
  let nextUrl: string | null = null;
  const { signal, dispose } = upstreamTimeout();
  try {
    const upstream = await fetchImpl(targetUrl, { redirect: "manual", signal });
    const text = (await readUpstreamText(upstream, REMOTE_BODY_MAX_BYTES))?.trim() ?? "";
    if (!text || text.length > 4096) throw new Error("bad remote body");
    if (!isPublicHttpUrl(text)) throw new Error("bad remote url");
    nextUrl = new URL(text).toString();
  } catch {
    // 回落：直跳原目标（已通过公网校验）
  } finally {
    dispose();
  }
  return new Response(null, {
    status: 302,
    headers: { Location: nextUrl ?? targetUrl, "Cache-Control": "no-store" },
  });
}

async function proxyCurlOfferResponse(targetUrl: string, fetchImpl: FetchLike): Promise<Response> {
  const { signal, dispose } = upstreamTimeout();
  try {
    const upstream = await fetchImpl(targetUrl, { redirect: "manual", signal });
    if (!upstream.ok) return notFoundResponse();
    const body = await readUpstreamText(upstream, CURL_BODY_MAX_BYTES);
    if (body === null) return notFoundResponse();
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
  } finally {
    dispose();
  }
}

/** 异步分支：处理 REMOTE（读取目标直跳 URL 后 302）与 CURL（服务端拉取返回）；非异步类型转同步分支。
 * #108 SSRF：目标与 REMOTE 解析出的下一跳都必须过 isPublicHttpUrl（内网/回环拒绝，fail closed）。 */
export async function createOfferResponseAsync(
  targetUrl: string,
  redirectType: unknown,
  fetchImpl: FetchLike = fetch,
): Promise<Response> {
  const type = normalizeRedirectType(redirectType);
  if (type !== "remote" && type !== "curl") return createOfferResponse(targetUrl, redirectType);
  if (!isPublicHttpUrl(targetUrl)) return notFoundResponse();
  return type === "remote"
    ? resolveRemoteOfferResponse(targetUrl, fetchImpl)
    : proxyCurlOfferResponse(targetUrl, fetchImpl);
}

export type LandingRedirectType = "302" | "meta" | "js" | "double_meta" | "without_referrer" | "middleware";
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
function hasUnsafeDestChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

function externalDestination(value: string, audience: string): URL {
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    hasUnsafeDestChar(value) ||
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

const LANDING_REDIRECT_TYPES: ReadonlySet<LandingRedirectType> = new Set([
  "302",
  "meta",
  "js",
  "double_meta",
  "without_referrer",
  "middleware",
]);

function assertLandingRedirectRequest(
  targetUrl: string,
  type: LandingRedirectType,
  audience: string,
  externalToken: string,
  phase: "entry" | "bridge",
): void {
  const validPhase = phase === "entry" || (phase === "bridge" && type === "double_meta");
  if (!LANDING_REDIRECT_TYPES.has(type) || !validPhase) invalidLanding();
  checkedExternalToken(externalToken);
  const target = externalDestination(targetUrl, audience);
  if (continuationKeys(target).length !== 1 || target.searchParams.get("_cta") !== externalToken) invalidLanding();
  urlBudget(targetUrl);
}

/** The double-meta bridge is read-only and must never invoke entry allocation or accounting. */
export function createLandingRedirectResponse(
  targetUrl: string,
  type: LandingRedirectType,
  audience: string,
  externalToken: string,
  phase: "entry" | "bridge" = "entry",
  middlewareTemplate = "",
): Response {
  assertLandingRedirectRequest(targetUrl, type, audience, externalToken, phase);
  const headers = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
  if (type === "302") return new Response(null, { status: 302, headers: { ...headers, Location: targetUrl } });
  if (type === "middleware") {
    const middlewareUrl = buildMiddlewareRedirectUrl(middlewareTemplate, targetUrl);
    // MaxConv 语义：未配置/关闭或非法 middleware URL 时，自动回退 Meta Refresh - No Referrer（without_referrer）。
    if (middlewareUrl) {
      return new Response(null, { status: 302, headers: { ...headers, Location: middlewareUrl } });
    }
  }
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
