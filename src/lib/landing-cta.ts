import { normalizeOfferLandingMetadata, type OfferLandingMetadata } from "./offer-landing-metadata";

const CONTEXT_MACRO_NAMES =
  "click_id|campaign_id|flow_id|landing_id|offer_id|source|keyword|country|device|sub_id_(?:[1-9]|10)|random";
const MACRO = new RegExp(`\\{(?:offer_name|offer_value:([^{}]{1,100})|(${CONTEXT_MACRO_NAMES}))\\}`, "gi");
const CONTEXT_MACRO_TEST = new RegExp(`\\{(?:${CONTEXT_MACRO_NAMES})\\}`, "i");
const RANDOM_MACRO_TEST = /\{random\}/i;
const RANDOM_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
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
const INERT_ATTRIBUTES = ["title", "alt", "aria-label"];
const MAX_MACRO_LENGTH = 114;
const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const escapeText = (value: string) =>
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

export interface LandingMacroContext {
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

function resolveContextMacro(context: LandingMacroContext | undefined, key: string): string | undefined {
  if (key === "random") return context?.random ?? generateRandomMacro();
  if (!context) return undefined;
  const mapped = DIRECT_MACRO_FIELDS[key as keyof typeof DIRECT_MACRO_FIELDS];
  if (mapped) return context[mapped];
  if (/^sub_id_(?:[1-9]|10)$/.test(key)) {
    const direct = (context as Record<string, unknown>)[key];
    if (typeof direct === "string") return direct;
    const fromMap = context.subIds && Object.hasOwn(context.subIds, key) ? context.subIds[key] : undefined;
    return typeof fromMap === "string" ? fromMap : undefined;
  }
  return undefined;
}

/** 直访 LP 未关联 Campaign 时给访客/排障者的明确提示（不生成破损链接）。 */
const UNCONFIGURED_CTA_TITLE = "CTA 未配置：请为该落地页关联 Campaign";

/** 点击链与直访链共用的 Landing HTML 响应头（安全契约不变）。 */
const LANDING_HTML_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
} as const;

/** 构造未改写的 Landing HTML 响应（无宏/无 CTA 目标时的快路径，也是直访渲染器的响应头唯一来源）。 */
export function landingHtmlResponse(html: string): Response {
  return new Response(html, { headers: LANDING_HTML_HEADERS });
}

export interface RewriteLandingCtaOptions {
  /**
   * 直访 Landing 分支（#1194）：没有可归因的 Campaign 入口时，`{offer}` 锚点必须被中和
   * （移除 href + 标记 `data-lp-cta="unconfigured"`），绝不把发布契约里的字面量占位符交给访客。
   */
  unconfiguredCta?: boolean;
  /** 点击/直访上下文宏（`{click_id}`/`{sub_id_1..10}`/`{random}` 等），仅在安全文本与惰性属性内展开。 */
  macros?: LandingMacroContext;
}

function createMacroExpander(metadata: OfferLandingMetadata | null, macroContext: LandingMacroContext | undefined) {
  return (source: string, encode: (value: string) => string) =>
    source.replace(MACRO, (token, offerValueKey?: string, contextKey?: string) => {
      if (contextKey !== undefined) {
        const value = resolveContextMacro(macroContext, contextKey.toLowerCase());
        return value === undefined ? token : encode(value);
      }
      if (!metadata) return token;
      if (offerValueKey === undefined) return encode(metadata.offerName ?? "");
      return Object.hasOwn(metadata.offerValues ?? {}, offerValueKey)
        ? encode(metadata.offerValues![offerValueKey])
        : token;
    });
}

/** Render current Offer metadata in ordinary text/inert attributes, retaining stored HTML unchanged.
 * After Click has no Offer yet: null leaves its macros literal. URL/CSS/script/event contexts
 * never expand Values. A null CTA retains the legacy paired Landing's existing links.
 */
export function rewriteLandingCta(
  html: string,
  ctaUrl: string | null,
  offer: OfferLandingMetadata | null = null,
  options: RewriteLandingCtaOptions = {},
): Response {
  const response = landingHtmlResponse(html);
  // Preserve the plain legacy hot path and avoid parsing pages without any applicable macro.
  // A CTA pass is only meaningful when the page still carries the `{offer}` anchor placeholder
  // (direct visits without a Campaign target neutralize it instead of leaking it to visitors).
  const ctaNeeded = html.includes("{offer}") && (Boolean(ctaUrl) || options.unconfiguredCta === true);
  const offerMacroNeeded = offer !== null && /\{offer_(?:name\}|value:)/i.test(html);
  const contextMacroNeeded =
    (options.macros !== undefined && CONTEXT_MACRO_TEST.test(html)) || RANDOM_MACRO_TEST.test(html);
  if (!ctaNeeded && !offerMacroNeeded && !contextMacroNeeded) return response;
  const metadata = offer ? normalizeOfferLandingMetadata(offer) : null;
  const hasMacros = metadata !== null || contextMacroNeeded;
  const expand = createMacroExpander(metadata, options.macros);
  let blocked = 0;
  let pending = "";
  return new HTMLRewriter()
    .on("a[href]", {
      element(element) {
        // Preserve the historical parsed CTA contract, including HTML links inside foreignObject.
        if (element.getAttribute("href") !== "{offer}") return;
        if (ctaUrl) {
          element.setAttribute("href", ctaUrl);
          return;
        }
        if (!options.unconfiguredCta) return;
        // 直访且无 Campaign 目标：不做任何导航（避免 /当前路径/{offer} 死链），并显式标记未配置。
        element.removeAttribute("href");
        element.setAttribute("data-lp-cta", "unconfigured");
        element.setAttribute("title", UNCONFIGURED_CTA_TITLE);
      },
    })
    .on("*", {
      element(element) {
        if (blocked) return;
        if (element.namespaceURI !== HTML_NAMESPACE) {
          // A foreign root may be self-closing; only elements with contents need a matching end handler.
          try {
            element.onEndTag(() => {
              blocked--;
            });
            blocked++;
          } catch (error) {
            if (!(error instanceof Error) || !/^(?:Parser error: )?No end tag\.?$/.test(error.message)) throw error;
          }
          return;
        }
        if (BLOCKED_ELEMENTS.has(element.tagName.toLowerCase())) {
          blocked++;
          element.onEndTag(() => {
            blocked--;
          });
          return;
        }
        if (!hasMacros) return;
        for (const name of INERT_ATTRIBUTES) {
          const original = element.getAttribute(name);
          if (original === null) continue;
          const rendered = expand(original, escapeText);
          if (rendered !== original) element.setAttribute(name, rendered);
        }
      },
    })
    .onDocument({
      text(chunk) {
        if (!hasMacros || blocked) return;
        const source = pending + chunk.text;
        const opening = chunk.lastInTextNode ? -1 : source.lastIndexOf("{");
        const hold =
          opening >= 0 && source.length - opening <= MAX_MACRO_LENGTH && !source.slice(opening).includes("}");
        const ready = hold ? source.slice(0, opening) : source;
        pending = hold ? source.slice(opening) : "";
        // HTMLRewriter text is source text: only inserted values are escaped, retaining existing entities.
        // A literal '<' that was text in the source must not combine with an inserted letter into a tag.
        const rendered = expand(ready, escapeText).replaceAll("<", "&lt;");
        if (pending || rendered !== chunk.text) chunk.replace(rendered, { html: true });
      },
    })
    .transform(response);
}
