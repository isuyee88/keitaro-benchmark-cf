/**
 * landing-site/macros.ts —— 落地页 HTML 的 Offer/CTA/上下文宏替换。
 *
 * 复用 landing-delivery-runtime 的宏契约（{offer_name}、{offer_value:<key>}、
 * 高频上下文宏 {click_id}/{campaign_id}/{flow_id}/{landing_id}/{offer_id}/{source}/
 * {keyword}/{country}/{device}/{sub_id_1..10}/{random} 与 CTA 占位 {offer}），
 * 为静态站点服务的 HTML 提供纯函数式替换。与 rewriteLandingCta 的差异：本函数
 * 不依赖 DOM 解析器，但仍会跳过 <script>/<style>/<textarea> 等阻断元素内容与 HTML 注释，
 * 仅展开惰性属性（title/alt/aria-label）和标签外安全文本，并 HTML 转义插值。
 *
 * 动态 Offer 元数据（如 {offer_value:payout}）在站点静态服务时通常无点击上下文，
 * 由调用方按可解析的 Offer 提供；解析不到的值原样保留宏。
 */

const CONTEXT_MACRO_NAMES =
  "click_id|campaign_id|flow_id|landing_id|offer_id|source|keyword|country|device|sub_id_(?:[1-9]|10)|random";
const MACRO = new RegExp(`\\{(?:offer_name|offer_value:([^{}]{1,100})|(${CONTEXT_MACRO_NAMES}))\\}`, "gi");
const RANDOM_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
// 阻断元素（script/style/textarea 等）内部不展开宏，避免纯文本路径产生 XSS 或破坏脚本文法。
const BLOCKED_ELEMENTS = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "plaintext",
  "noscript",
]);
// 与 landing-cta.ts 保持一致：HTML 标签内仅允许展开惰性文本属性，绝不展开 href/src/style/on* 等危险属性。
const INERT_ATTRIBUTES = new Set(["title", "alt", "aria-label"]);

export interface LandingMacroInput {
  offerName?: string;
  offerValues?: Readonly<Record<string, string>>;
  /** CTA 目标 URL，替换锚点 href 占位 {offer}；缺省则保留 {offer} 字面量。 */
  ctaUrl?: string | null;
  clickId?: string;
  campaignId?: string;
  flowId?: string;
  landingId?: string;
  offerId?: string;
  source?: string;
  keyword?: string;
  country?: string;
  device?: string;
  subIds?: Readonly<Record<string, string | undefined>>;
  sub_id_1?: string;
  sub_id_2?: string;
  sub_id_3?: string;
  sub_id_4?: string;
  sub_id_5?: string;
  sub_id_6?: string;
  sub_id_7?: string;
  sub_id_8?: string;
  sub_id_9?: string;
  sub_id_10?: string;
  random?: string;
}

export interface LandingMacroResult {
  html: string;
  count: number;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

function generateRandomMacro(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += RANDOM_ALPHABET[bytes[i]! % RANDOM_ALPHABET.length];
  }
  return out;
}

const DIRECT_MACRO_FIELDS = {
  click_id: "clickId",
  campaign_id: "campaignId",
  flow_id: "flowId",
  landing_id: "landingId",
  offer_id: "offerId",
  source: "source",
  keyword: "keyword",
  country: "country",
  device: "device",
} as const;

function resolveInputContextMacro(input: LandingMacroInput, key: string): string | undefined {
  if (key === "random") return input.random ?? generateRandomMacro();
  const mapped = DIRECT_MACRO_FIELDS[key as keyof typeof DIRECT_MACRO_FIELDS];
  if (mapped) return input[mapped];
  if (/^sub_id_(?:[1-9]|10)$/.test(key)) {
    const direct = (input as Record<string, unknown>)[key];
    if (typeof direct === "string") return direct;
    const fromMap = input.subIds && Object.hasOwn(input.subIds, key) ? input.subIds[key] : undefined;
    return typeof fromMap === "string" ? fromMap : undefined;
  }
  return undefined;
}

type MacroExpander = (segment: string) => string;

interface TagRewriteResult {
  html: string;
  blockedTag?: string;
  isClosing?: boolean;
}

function findTagEnd(html: string, start: number): number {
  let j = start;
  let quote: '"' | "'" | null = null;
  while (j < html.length) {
    const ch = html[j]!;
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return j;
    }
    j++;
  }
  return -1;
}

function formatAttributeValue(attrName: string, quote: string, encodedValue: string): string {
  return quote ? `${attrName}=${quote}${encodedValue}${quote}` : `${attrName}="${encodedValue}"`;
}

function rewriteSingleAttribute(
  fullAttr: string,
  attrName: string,
  quote: string,
  rawValue: string,
  tagName: string,
  ctaUrl: string | null,
  expandMacros: MacroExpander,
  onReplace: () => void,
): string {
  const lowerAttr = attrName.toLowerCase();
  if (tagName === "a" && lowerAttr === "href" && rawValue === "{offer}" && ctaUrl) {
    onReplace();
    return formatAttributeValue(attrName, quote, escapeHtml(ctaUrl));
  }
  if (!INERT_ATTRIBUTES.has(lowerAttr)) return fullAttr;
  const expanded = expandMacros(rawValue);
  return expanded === rawValue ? fullAttr : formatAttributeValue(attrName, quote, expanded);
}

function rewriteTagAttributes(
  attrPart: string,
  tagName: string,
  ctaUrl: string | null,
  expandMacros: MacroExpander,
  onReplace: () => void,
): string {
  // 仅扫描属性值，保持未改动的属性原始格式；仅展开 INERT_ATTRIBUTES，或 a[href="{offer}"]。
  return attrPart.replace(
    /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
    (fullAttr, attrName: string, doubleVal?: string, singleVal?: string, unquotedVal?: string) => {
      const quote = doubleVal !== undefined ? '"' : singleVal !== undefined ? "'" : "";
      const rawValue = doubleVal ?? singleVal ?? unquotedVal;
      if (rawValue === undefined) return fullAttr;
      return rewriteSingleAttribute(fullAttr, attrName, quote, rawValue, tagName, ctaUrl, expandMacros, onReplace);
    },
  );
}

function rewriteTagSource(
  tagSource: string,
  ctaUrl: string | null,
  expandMacros: MacroExpander,
  onReplace: () => void,
): TagRewriteResult {
  if (tagSource.startsWith("<!--") || tagSource.startsWith("<!")) {
    return { html: tagSource };
  }
  const closeMatch = /^<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>$/.exec(tagSource);
  if (closeMatch) {
    const tagName = closeMatch[1]!.toLowerCase();
    return { html: tagSource, blockedTag: BLOCKED_ELEMENTS.has(tagName) ? tagName : undefined, isClosing: true };
  }
  const openMatch = /^<([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*?)(\/?)>$/.exec(tagSource);
  if (!openMatch) {
    return { html: tagSource };
  }
  const rawTagName = openMatch[1]!;
  const tagName = rawTagName.toLowerCase();
  const selfClosing = openMatch[3]!;
  const rewrittenAttrs = rewriteTagAttributes(openMatch[2]!, tagName, ctaUrl, expandMacros, onReplace);
  return {
    html: `<${rawTagName}${rewrittenAttrs}${selfClosing}>`,
    blockedTag: BLOCKED_ELEMENTS.has(tagName) && !selfClosing ? tagName : undefined,
    isClosing: false,
  };
}

function isMatchingClosingBlockedTag(tagSource: string, expectedTag: string): boolean {
  const closeMatch = /^<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>$/.exec(tagSource);
  return closeMatch !== null && closeMatch[1]!.toLowerCase() === expectedTag;
}

function createMacroExpander(input: LandingMacroInput, onReplace: () => void): MacroExpander {
  const offerName = input.offerName;
  const offerValues = input.offerValues ?? {};
  return (segment) =>
    segment.replace(MACRO, (token, offerValueKey?: string, contextKey?: string) => {
      let value: string | undefined;
      if (contextKey !== undefined) {
        value = resolveInputContextMacro(input, contextKey.toLowerCase());
      } else if (offerValueKey === undefined) {
        value = offerName;
      } else if (Object.hasOwn(offerValues, offerValueKey)) {
        value = offerValues[offerValueKey];
      }
      if (value === undefined) return token;
      onReplace();
      return escapeHtml(value);
    });
}

/** 替换 Offer 与上下文宏并安全转义插值；未提供的宏（undefined）原样保留。返回替换后的 HTML 与替换次数。 */
export function applyLandingMacros(html: string, input: LandingMacroInput): LandingMacroResult {
  const ctaUrl = input.ctaUrl ? input.ctaUrl : null;
  let count = 0;
  const onReplace = () => {
    count++;
  };
  const expandMacros = createMacroExpander(input, onReplace);

  let out = "";
  let i = 0;
  const blockedStack: string[] = [];

  while (i < html.length) {
    if (html[i] !== "<") {
      const nextLt = html.indexOf("<", i);
      const textEnd = nextLt === -1 ? html.length : nextLt;
      const chunk = html.slice(i, textEnd);
      out += blockedStack.length === 0 ? expandMacros(chunk) : chunk;
      i = textEnd;
      continue;
    }

    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      const closeIdx = end === -1 ? html.length : end + 3;
      out += html.slice(i, closeIdx);
      i = closeIdx;
      continue;
    }

    const closeGt = findTagEnd(html, i + 1);
    if (closeGt === -1) {
      out += blockedStack.length === 0 ? expandMacros(html.slice(i)) : html.slice(i);
      break;
    }

    const tagSource = html.slice(i, closeGt + 1);
    if (blockedStack.length > 0) {
      if (isMatchingClosingBlockedTag(tagSource, blockedStack[blockedStack.length - 1]!)) {
        blockedStack.pop();
      }
      out += tagSource;
    } else {
      const parsed = rewriteTagSource(tagSource, ctaUrl, expandMacros, onReplace);
      out += parsed.html;
      if (parsed.blockedTag && !parsed.isClosing) blockedStack.push(parsed.blockedTag);
    }
    i = closeGt + 1;
  }

  return { html: out, count };
}
