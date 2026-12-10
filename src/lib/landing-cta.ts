import { normalizeOfferLandingMetadata, type OfferLandingMetadata } from "./offer-landing-metadata";

const MACRO = /\{(?:offer_name|offer_value:([^{}]{1,100}))\}/gi;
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
  const macroNeeded = offer !== null && /\{offer_(?:name\}|value:)/i.test(html);
  if (!ctaNeeded && !macroNeeded) return response;
  const metadata = offer ? normalizeOfferLandingMetadata(offer) : null;
  const expand = (source: string, encode: (value: string) => string) =>
    source.replace(MACRO, (token, key?: string) => {
      if (!metadata) return token;
      if (key === undefined) return encode(metadata.offerName ?? "");
      return Object.hasOwn(metadata.offerValues ?? {}, key) ? encode(metadata.offerValues![key]) : token;
    });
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
        if (!metadata) return;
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
        if (!metadata || blocked) return;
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
