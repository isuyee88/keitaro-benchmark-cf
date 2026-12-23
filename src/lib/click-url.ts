// click-url.ts —— 点击 302 目标 URL 的唯一构造点（纯函数，可单测）。
// 归因键（每击新签的 ct3 token）必须传给下游网络，否则 postback 无法关联到本次点击：
// - offer URL 含 {subid} / {click_id} 占位符 → 原地替换（占位符按原样替换，token 字符集 URL-safe）
// - 否则追加/覆盖查询参数 `subid`，保留既有 query 与 hash
// 安全：只接受 http(s) offer URL（offers 表已校验）；不把用户输入拼进目标，token 只含引用。
import { injectSubIdAfterOfferId, type SubIdPlacement } from "../../shared/smart-subid";
import { underscoreCt3Token } from "./ct3";

const PLACEHOLDER_RE = /\{(subid|click_id)(:_)?\}/gi;

function replaceOfferPlaceholders(
  offerUrl: string,
  clickToken: string,
): {
  url: string;
  hasPlaceholder: boolean;
  protectedParams: Set<string>;
} {
  const hasPlaceholder = PLACEHOLDER_RE.test(offerUrl);
  PLACEHOLDER_RE.lastIndex = 0;
  const protectedParams = new Set<string>();
  if (!hasPlaceholder) return { url: offerUrl, hasPlaceholder: false, protectedParams };
  try {
    for (const [name, value] of new URL(offerUrl).searchParams) {
      PLACEHOLDER_RE.lastIndex = 0;
      if (PLACEHOLDER_RE.test(value)) protectedParams.add(name);
    }
  } catch {
    // A malformed URL is returned after replacing only the supported token placeholders below.
  }
  const url = offerUrl.replace(PLACEHOLDER_RE, (_token, _key, modifier?: string) =>
    modifier ? underscoreCt3Token(clickToken) : clickToken,
  );
  return { url, hasPlaceholder: true, protectedParams };
}

function mergeOutboundRedirectParams(
  u: URL,
  clickToken: string,
  param: string,
  protectedParams: Set<string>,
  outboundParams: Record<string, string>,
  networkParams: Record<string, string>,
): void {
  const signedParams = Object.fromEntries(
    Object.entries(outboundParams).filter(
      ([, value]) => clickToken && (value.includes(clickToken) || value.includes(underscoreCt3Token(clickToken))),
    ),
  );
  const params = { ...outboundParams, ...networkParams, ...signedParams };
  for (const [name, value] of Object.entries(params)) {
    if (name && name !== param && name !== "token" && !protectedParams.has(name) && value !== "") {
      u.searchParams.set(name, value);
    }
  }
}

export function buildOfferRedirectUrl(
  offerUrl: string,
  clickToken: string,
  param = "subid",
  outboundParams: Record<string, string> = {},
  networkParams: Record<string, string> = {},
): string {
  const replaced = replaceOfferPlaceholders(offerUrl, clickToken);
  try {
    const u = new URL(replaced.url);
    mergeOutboundRedirectParams(u, clickToken, param, replaced.protectedParams, outboundParams, networkParams);
    if (!replaced.hasPlaceholder) u.searchParams.set(param, clickToken);
    return u.toString();
  } catch {
    return replaced.url;
  }
}

/**
 * Smart variant of `buildOfferRedirectUrl`: detects the affiliate network Sub ID parameter
 * and inserts `clickToken` immediately after the Offer ID parameter when no explicit placeholder exists.
 */
export function buildSmartOfferRedirectUrl(
  offerUrl: string,
  clickToken: string,
  options: {
    networkHint?: string;
    customSubIdParam?: string;
    placement?: SubIdPlacement;
    outboundParams?: Record<string, string>;
    networkParams?: Record<string, string>;
  } = {},
): string {
  const replaced = replaceOfferPlaceholders(offerUrl, clickToken);
  const injected = replaced.hasPlaceholder
    ? { url: replaced.url, match: { subIdParam: "subid" } }
    : injectSubIdAfterOfferId(replaced.url, clickToken, {
        networkHint: options.networkHint,
        customSubIdParam: options.customSubIdParam,
        placement: options.placement ?? "after_offer_id",
      });
  try {
    const u = new URL(injected.url);
    mergeOutboundRedirectParams(
      u,
      clickToken,
      injected.match.subIdParam,
      replaced.protectedParams,
      options.outboundParams ?? {},
      options.networkParams ?? {},
    );
    return u.toString();
  } catch {
    return injected.url;
  }
}
