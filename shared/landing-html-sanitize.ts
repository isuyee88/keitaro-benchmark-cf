/**
 * Lightweight zero-dependency HTML sanitizer for modular landing rich text (Workers runtime).
 *
 * @module shared/landing-html-sanitize
 */

const SAFE_URL_PROTOCOLS = /^(https?:|\/|#|mailto:)/i;
const ALLOWED_HTML_TAGS = new Set([
  "p",
  "br",
  "hr",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "mark",
  "a",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "blockquote",
  "code",
  "pre",
  "img",
  "figure",
  "figcaption",
  "span",
  "div",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
]);
const ALLOWED_ATTRS_BY_TAG: Record<string, Set<string>> = {
  a: new Set(["target", "rel"]),
  img: new Set(["alt", "width", "height", "loading"]),
};

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function isAllowedUrlAttr(attrName: string, trimmed: string): boolean {
  if (attrName === "src" && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed)) return true;
  if (trimmed === "{target}" || trimmed.startsWith("{target}")) return true;
  if (/^\{\{offer:/i.test(trimmed) || /^\{(click_id|subid|campaign_id)\}/i.test(trimmed)) return true;
  return SAFE_URL_PROTOCOLS.test(trimmed);
}

function sanitizeSingleAttr(tagSpecific: Set<string> | undefined, attrName: string, attrVal: string): string | null {
  if (!attrName || attrName.startsWith("on") || attrName === "style" || attrName === "srcdoc") return null;
  if (attrName === "href" || attrName === "src") {
    const trimmed = attrVal.trim();
    return isAllowedUrlAttr(attrName, trimmed) ? `${attrName}="${escapeAttr(trimmed)}"` : null;
  }
  if (attrName === "class" || tagSpecific?.has(attrName)) {
    return `${attrName}="${escapeAttr(attrVal)}"`;
  }
  return null;
}

function sanitizeTagAttributes(tag: string, rawAttrs: string): string[] {
  const safeAttrs: string[] = [];
  const attrPattern = /([a-zA-Z0-9:-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  const tagSpecific = ALLOWED_ATTRS_BY_TAG[tag];
  for (const m of rawAttrs.matchAll(attrPattern)) {
    const attrName = (m[1] ?? "").toLowerCase();
    const attrVal = m[2] ?? m[3] ?? m[4] ?? "";
    const formatted = sanitizeSingleAttr(tagSpecific, attrName, attrVal);
    if (formatted) safeAttrs.push(formatted);
  }
  if (tag === "a" && !safeAttrs.some((a) => a.startsWith("rel="))) {
    safeAttrs.push('rel="noreferrer noopener"');
  }
  return safeAttrs;
}

/** 轻量级白名单 HTML 清洗器（Workers 无 DOM 环境下运行）。 */
export function sanitizeRichHtml(rawHtml: string): string {
  if (!rawHtml) return "";
  const stripped = rawHtml
    .replace(/<(script|style|iframe|object|embed|form|svg|math|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|style|iframe|object|embed|form|svg|math|noscript)\b[^>]*\/?>/gi, "");
  return stripped.replace(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g, (full, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_HTML_TAGS.has(tag)) return "";
    if (full.startsWith("</")) return `</${tag}>`;
    const safeAttrs = sanitizeTagAttributes(tag, rawAttrs);
    const selfClosing = tag === "br" || tag === "hr" || tag === "img" ? " /" : "";
    return `<${tag}${safeAttrs.length ? " " + safeAttrs.join(" ") : ""}${selfClosing}>`;
  });
}
