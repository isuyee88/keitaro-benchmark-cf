/**
 * landing-site/macros.ts —— 落地页 HTML 的 Offer/CTA/上下文宏替换。
 *
 * 复用 landing-delivery-runtime 的宏契约（{offer_name}、{offer_value:<key>}、
 * 高频上下文宏 {click_id}/{campaign_id}/{flow_id}/{landing_id}/{offer_id}/{source}/
 * {keyword}/{country}/{device}/{sub_id_1..10}/{random} 与 CTA 占位 {offer}），
 * 为静态站点服务的 HTML 提供纯函数式替换。与 rewriteLandingCta 的差异：本函数
 * 不解析 DOM，但仍会跳过 <script>/<style>/<textarea> 等阻断元素内容并 HTML 转义插值。
 *
 * 动态 Offer 元数据（如 {offer_value:payout}）在站点静态服务时通常无点击上下文，
 * 由调用方按可解析的 Offer 提供；解析不到的值原样保留宏。
 */

const CONTEXT_MACRO_NAMES =
  "click_id|campaign_id|flow_id|landing_id|offer_id|source|keyword|country|device|sub_id_(?:[1-9]|10)|random";
const MACRO = new RegExp(`\\{(?:offer_name|offer_value:([^{}]{1,100})|(${CONTEXT_MACRO_NAMES}))\\}`, "gi");
const CTA_PLACEHOLDER = /\{offer\}/g;
const RANDOM_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
// 阻断元素（script/style/textarea 等）内部不展开宏，避免纯文本路径产生 XSS 或破坏脚本文法。
const BLOCKED_TAG_SPAN =
  /<(script|style|textarea|title|xmp|iframe|noembed|noframes|plaintext|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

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

/** 替换 Offer 与上下文宏并安全转义插值；未提供的宏（undefined）原样保留。返回替换后的 HTML 与替换次数。 */
export function applyLandingMacros(html: string, input: LandingMacroInput): LandingMacroResult {
  const offerName = input.offerName;
  const offerValues = input.offerValues ?? {};
  let count = 0;
  const replaceOutsideBlocked = (segment: string): string =>
    segment.replace(MACRO, (token, offerValueKey?: string, contextKey?: string) => {
      if (contextKey !== undefined) {
        const value = resolveInputContextMacro(input, contextKey.toLowerCase());
        if (value === undefined) return token;
        count++;
        return escapeHtml(value);
      }
      const value =
        offerValueKey === undefined
          ? offerName
          : Object.hasOwn(offerValues, offerValueKey)
            ? offerValues[offerValueKey]
            : undefined;
      if (value === undefined) return token;
      count++;
      return escapeHtml(value);
    });

  let out = "";
  let cursor = 0;
  BLOCKED_TAG_SPAN.lastIndex = 0;
  for (let match = BLOCKED_TAG_SPAN.exec(html); match !== null; match = BLOCKED_TAG_SPAN.exec(html)) {
    out += replaceOutsideBlocked(html.slice(cursor, match.index));
    out += match[0];
    cursor = match.index + match[0].length;
  }
  out += replaceOutsideBlocked(html.slice(cursor));

  if (input.ctaUrl) {
    out = out.replace(CTA_PLACEHOLDER, () => {
      count++;
      return input.ctaUrl!;
    });
  }
  return { html: out, count };
}
