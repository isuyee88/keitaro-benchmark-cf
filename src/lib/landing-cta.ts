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

/** Render current Offer metadata in ordinary text/inert attributes, retaining stored HTML unchanged.
 * After Click has no Offer yet: null leaves its macros literal. URL/CSS/script/event contexts
 * never expand Values. A null CTA retains the legacy paired Landing's existing links.
 */
export function rewriteLandingCta(
  html: string,
  ctaUrl: string | null,
  offer: OfferLandingMetadata | null = null,
): Response {
  const response = new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
  // Preserve the plain legacy hot path and avoid parsing pages without any applicable macro.
  if (!ctaUrl && (!offer || !/\{offer_(?:name\}|value:)/i.test(html))) return response;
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
        if (ctaUrl && element.getAttribute("href") === "{offer}") element.setAttribute("href", ctaUrl);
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
