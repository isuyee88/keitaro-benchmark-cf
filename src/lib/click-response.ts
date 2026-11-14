import { INBOUND_PARAMETER_KEYS } from "../../shared/inbound-parameters";
import { CTA_TOKEN_MAX_LENGTH } from "./cta-token";
import { safeIndependentOfferUrl } from "./independent-offer-url";

export type OfferRedirectType = "301" | "302" | "meta" | "js";

/** Old KV snapshots have no redirectType; keep their HTTP 302 behavior. */
export function normalizeRedirectType(value: unknown): OfferRedirectType {
  return value === "301" || value === "meta" || value === "js" ? value : "302";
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
