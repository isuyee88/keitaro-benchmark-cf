import { parseModularContent, sanitizeRichHtml, type ModularContent } from "../../shared/landing-modular-runtime";
import {
  escapeHtmlText,
  isSafeDisplayUrl,
  renderFloatingParts,
  renderModularBlocksHtml,
  renderTopListItems,
  renderTrackingPixelsHtml,
  resolveTrackingUrl,
} from "./landing-blocks-renderer";
import { buildEdgeCacheKey, getEdgeCache } from "./landing-site/edge-cache";
import { buildBuiltInThemeSkeleton } from "./landing-themes-css";
import { injectTargetIntoMiddlewareHtml } from "./redirection-middleware";
import { renderSmartTrackingScriptHtml } from "./smart-tracking-script";

const SKELETON_EDGE_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=3600";

export function isAllowedTemplateUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function readCachedSkeleton(edgeCache: Cache | null, cacheKey: Request | null): Promise<string | null> {
  if (!edgeCache || !cacheKey) return null;
  try {
    const cached = await edgeCache.match(cacheKey);
    return cached ? await cached.text() : null;
  } catch {
    return null;
  }
}

function writeCachedSkeleton(edgeCache: Cache | null, cacheKey: Request | null, html: string): void {
  if (!edgeCache || !cacheKey) return;
  const cacheResp = new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": SKELETON_EDGE_CACHE_CONTROL,
    },
  });
  void edgeCache.put(cacheKey, cacheResp).catch(() => undefined);
}

/**
 * 从 Cloudflare Pages 拉取静态 HTML 骨架（带 1.5s 超时、SSRF 校验与 Workers `caches.default` 边缘缓存）。
 */
export async function fetchTemplateSkeleton(
  templateUrl: string,
  fetcher: typeof fetch = fetch,
  timeoutMs = 1500,
  options?: { useEdgeCache?: boolean },
): Promise<string | null> {
  if (!isAllowedTemplateUrl(templateUrl)) return null;
  const edgeCache = (options?.useEdgeCache ?? fetcher === fetch) ? getEdgeCache() : null;
  const cacheKey = edgeCache
    ? buildEdgeCacheKey(templateUrl, `/__edge_cache/lp-skeleton/${encodeURIComponent(templateUrl)}`)
    : null;
  const cachedHtml = await readCachedSkeleton(edgeCache, cacheKey);
  if (cachedHtml !== null) return cachedHtml;
  try {
    const res = await fetcher(templateUrl, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "text/html,application/xhtml+xml" },
    });
    if (!res.ok) return null;
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!ct.includes("text/html") && !ct.includes("application/xhtml+xml")) return null;
    const html = await res.text();
    writeCachedSkeleton(edgeCache, cacheKey, html);
    return html;
  } catch {
    return null;
  }
}

function buildSlotValueMap(
  content: ModularContent,
  checkedTargetUrl: string,
): Record<string, { html: string; textOnly?: boolean; attrUrl?: string }> {
  const subIds = content.tracking?.subIdParams ?? {};
  const safeHeroCta = resolveTrackingUrl(content.ctaUrl, checkedTargetUrl, subIds, "hero");
  const floating = renderFloatingParts(content.floating, checkedTargetUrl, subIds, content.blocks);
  const blocksHtml =
    content.blocks && content.blocks.length > 0
      ? renderModularBlocksHtml(content.blocks, checkedTargetUrl, subIds)
      : "";

  const map: Record<string, { html: string; textOnly?: boolean; attrUrl?: string }> = {
    "hero.title": { html: escapeHtmlText(content.title || ""), textOnly: true },
    "hero.subtitle": { html: escapeHtmlText(content.subtitle || ""), textOnly: true },
    "hero.badge": { html: escapeHtmlText(content.badge || ""), textOnly: true },
    "hero.cta": { html: escapeHtmlText(content.ctaText || "Continue"), attrUrl: safeHeroCta },
    "rich.body": { html: sanitizeRichHtml(content.richBodyHtml || "") },
    "items.list": { html: renderTopListItems(content.items || [], checkedTargetUrl, subIds) },
    disclaimer: { html: escapeHtmlText(content.disclaimer || ""), textOnly: true },
    blocks: { html: blocksHtml },
    "floating.top": { html: floating.topHtml },
    "floating.bottom": { html: floating.bottomHtml },
  };
  if (content.heroImage && isSafeDisplayUrl(content.heroImage)) {
    map["hero.image"] = {
      html: `<img src="${escapeHtmlText(content.heroImage)}" alt="${escapeHtmlText(content.title || "Hero")}" />`,
      attrUrl: content.heroImage,
    };
  }
  return map;
}

function injectTrackingPixels(html: string, content: ModularContent): string {
  let out = html;
  const pixelHtml = renderTrackingPixelsHtml(content.tracking);
  if (pixelHtml) {
    if (/<\/head>/i.test(out)) {
      out = out.replace(/<\/head>/i, `${pixelHtml}</head>`);
    } else if (/<\/body>/i.test(out)) {
      out = out.replace(/<\/body>/i, `${pixelHtml}</body>`);
    } else {
      out = `${out}${pixelHtml}`;
    }
  }
  const smartScript = renderSmartTrackingScriptHtml(content.tracking);
  if (smartScript) {
    if (/<\/body>/i.test(out)) {
      out = out.replace(/<\/body>/i, `${smartScript}</body>`);
    } else {
      out = `${out}${smartScript}`;
    }
  }
  return out;
}

export async function assembleBuiltInModularLandingHtml(
  rawContent: unknown,
  checkedTargetUrl: string,
): Promise<string | null> {
  const content = parseModularContent(rawContent);
  if (!content) return null;
  const skeleton = buildBuiltInThemeSkeleton(content.theme, content.title || "Landing Page");
  return assembleModularLandingHtml(skeleton, content, checkedTargetUrl);
}

/**
 * 使用 Cloudflare `HTMLRewriter`（Workers 运行时）将模块化内容注入静态 Pages 骨架（或内置主题骨架）的 `data-slot` 占位符；
 * 在 Node/Vitest 单元测试无 `HTMLRewriter` 全局对象时，自动回落等价的确定性 `data-slot` 替换器。
 */
export async function assembleModularLandingHtml(
  skeletonHtml: string,
  rawContent: unknown,
  checkedTargetUrl: string,
): Promise<string> {
  const content = parseModularContent(rawContent);
  if (!content) {
    return injectTargetIntoMiddlewareHtml(skeletonHtml, checkedTargetUrl);
  }
  const slotMap = buildSlotValueMap(content, checkedTargetUrl);

  const GlobalHTMLRewriter = (globalThis as { HTMLRewriter?: new () => HTMLRewriter }).HTMLRewriter;
  if (typeof GlobalHTMLRewriter === "function") {
    let rewriter = new GlobalHTMLRewriter();
    rewriter = rewriter.on("[data-slot]", {
      element(el) {
        const slotName = el.getAttribute("data-slot");
        if (!slotName) return;
        const entry = slotMap[slotName];
        if (!entry) return;
        const tag = el.tagName.toLowerCase();
        if (slotName === "hero.image" && tag === "img" && entry.attrUrl) {
          el.setAttribute("src", entry.attrUrl);
          return;
        }
        if (slotName === "hero.cta" && tag === "a" && entry.attrUrl) {
          el.setAttribute("href", entry.attrUrl);
          el.setAttribute("rel", "noreferrer noopener");
          el.setInnerContent(entry.html, { html: true });
          return;
        }
        if (entry.html) {
          el.setInnerContent(entry.html, { html: true });
        }
      },
    });
    const out = await rewriter
      .transform(new Response(skeletonHtml, { headers: { "Content-Type": "text/html" } }))
      .text();
    return injectTargetIntoMiddlewareHtml(injectTrackingPixels(out, content), checkedTargetUrl);
  }

  let assembled = skeletonHtml;
  for (const [slotName, entry] of Object.entries(slotMap)) {
    const escapedSlot = slotName.replaceAll(".", "\\.");
    if (slotName === "hero.image" && entry.attrUrl) {
      const imgPattern = new RegExp(`(<img\\b[^>]*\\bdata-slot=["']${escapedSlot}["'][^>]*)(>)`, "gi");
      const escapedUrl = escapeHtmlText(entry.attrUrl);
      assembled = assembled.replace(
        imgPattern,
        (_m, open: string, close: string) => `${open} src="${escapedUrl}"${close}`,
      );
    }
    if (slotName === "hero.cta" && entry.attrUrl) {
      const aPattern = new RegExp(`(<a\\b[^>]*\\bdata-slot=["']${escapedSlot}["'][^>]*)(>)([\\s\\S]*?)(<\\/a>)`, "gi");
      const escapedUrl = escapeHtmlText(entry.attrUrl);
      assembled = assembled.replace(
        aPattern,
        (_m, open: string, gt: string, _inner: string, close: string) =>
          `${open} href="${escapedUrl}" rel="noreferrer noopener"${gt}${entry.html}${close}`,
      );
      continue;
    }
    if (entry.html) {
      const blockPattern = new RegExp(
        `(<([a-zA-Z0-9-]+)\\b[^>]*\\bdata-slot=["']${escapedSlot}["'][^>]*>)([\\s\\S]*?)(<\\/\\2>)`,
        "gi",
      );
      assembled = assembled.replace(
        blockPattern,
        (_m, openTag: string, _tag: string, _inner: string, closeTag: string) => `${openTag}${entry.html}${closeTag}`,
      );
    }
  }
  return injectTargetIntoMiddlewareHtml(injectTrackingPixels(assembled, content), checkedTargetUrl);
}
