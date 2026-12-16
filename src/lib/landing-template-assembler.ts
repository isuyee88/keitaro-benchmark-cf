import {
  parseModularContent,
  sanitizeRichHtml,
  type ModularContent,
  type ModularListItem,
} from "../../shared/landing-modular";
import { injectTargetIntoMiddlewareHtml } from "./redirection-middleware";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function isSafeDisplayUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/lp/media/") || trimmed.startsWith("{target}")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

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

export function renderTopNListItemsHtml(items: readonly ModularListItem[], checkedTargetUrl: string): string {
  if (!items.length) return "";
  return items
    .map((item) => {
      const rank = Math.max(1, Math.min(100, item.rank));
      const title = escapeHtml(item.title);
      const badge = item.badge ? `<span class="tc-slot-badge">${escapeHtml(item.badge)}</span>` : "";
      const rating = item.rating ? `<span class="tc-slot-rating">${escapeHtml(item.rating)}</span>` : "";
      const img =
        item.image && isSafeDisplayUrl(item.image)
          ? `<img class="tc-slot-img" src="${escapeHtml(item.image)}" alt="${title}" loading="lazy" />`
          : "";
      const summary = item.summary ? `<p class="tc-slot-summary">${escapeHtml(item.summary)}</p>` : "";
      const pros =
        item.pros && item.pros.length
          ? `<ul class="tc-slot-pros">${item.pros.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>`
          : "";
      const rawCta = item.ctaUrl && isSafeDisplayUrl(item.ctaUrl) ? item.ctaUrl : "{target}";
      const resolvedCta = rawCta.replaceAll("{target}", checkedTargetUrl);
      const ctaText = escapeHtml(item.ctaText || "Learn More");
      return `<article class="tc-slot-card" data-rank="${rank}"><div class="tc-slot-head"><span class="tc-slot-rank">#${rank}</span><h2 class="tc-slot-title">${title}</h2>${badge}${rating}</div>${img}${summary}${pros}<a class="tc-slot-cta" href="${escapeHtml(resolvedCta)}" rel="noreferrer noopener">${ctaText}</a></article>`;
    })
    .join("");
}

/**
 * 从 Cloudflare Pages 拉取静态 HTML 骨架（带 1.5s 超时与 SSRF 校验）。
 */
export async function fetchTemplateSkeleton(
  templateUrl: string,
  fetcher: typeof fetch = fetch,
  timeoutMs = 1500,
): Promise<string | null> {
  if (!isAllowedTemplateUrl(templateUrl)) return null;
  try {
    const res = await fetcher(templateUrl, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "text/html,application/xhtml+xml" },
    });
    if (!res.ok) return null;
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!ct.includes("text/html") && !ct.includes("application/xhtml+xml")) return null;
    return await res.text();
  } catch {
    return null;
  }
}

function buildSlotValueMap(
  content: ModularContent,
  checkedTargetUrl: string,
): Record<string, { html: string; textOnly?: boolean; attrUrl?: string }> {
  const safeHeroCta =
    content.ctaUrl && isSafeDisplayUrl(content.ctaUrl)
      ? content.ctaUrl.replaceAll("{target}", checkedTargetUrl)
      : checkedTargetUrl;

  const map: Record<string, { html: string; textOnly?: boolean; attrUrl?: string }> = {
    "hero.title": { html: escapeHtml(content.title || ""), textOnly: true },
    "hero.subtitle": { html: escapeHtml(content.subtitle || ""), textOnly: true },
    "hero.badge": { html: escapeHtml(content.badge || ""), textOnly: true },
    "hero.cta": { html: escapeHtml(content.ctaText || "Continue"), attrUrl: safeHeroCta },
    "rich.body": { html: sanitizeRichHtml(content.richBodyHtml || "") },
    "items.list": { html: renderTopNListItemsHtml(content.items || [], checkedTargetUrl) },
    disclaimer: { html: escapeHtml(content.disclaimer || ""), textOnly: true },
  };
  if (content.heroImage && isSafeDisplayUrl(content.heroImage)) {
    map["hero.image"] = {
      html: `<img src="${escapeHtml(content.heroImage)}" alt="${escapeHtml(content.title || "Hero")}" />`,
      attrUrl: content.heroImage,
    };
  }
  return map;
}

/**
 * 使用 Cloudflare `HTMLRewriter`（Workers 运行时）将模块化内容注入静态 Pages 骨架的 `data-slot` 占位符；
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
    return injectTargetIntoMiddlewareHtml(out, checkedTargetUrl);
  }

  // Node/Vitest fallback: deterministic attribute-aware replacement for <tag ... data-slot="name">...</tag>
  let assembled = skeletonHtml;
  for (const [slotName, entry] of Object.entries(slotMap)) {
    const escapedSlot = slotName.replaceAll(".", "\\.");
    if (slotName === "hero.image" && entry.attrUrl) {
      const imgPattern = new RegExp(`(<img\\b[^>]*\\bdata-slot=["']${escapedSlot}["'][^>]*)(>)`, "gi");
      assembled = assembled.replace(imgPattern, `$1 src="${escapeHtml(entry.attrUrl)}"$2`);
    }
    if (slotName === "hero.cta" && entry.attrUrl) {
      const aPattern = new RegExp(`(<a\\b[^>]*\\bdata-slot=["']${escapedSlot}["'][^>]*)(>)([\\s\\S]*?)(<\\/a>)`, "gi");
      assembled = assembled.replace(
        aPattern,
        `$1 href="${escapeHtml(entry.attrUrl)}" rel="noreferrer noopener"$2${entry.html}$4`,
      );
      continue;
    }
    if (entry.html) {
      const blockPattern = new RegExp(
        `(<([a-zA-Z0-9-]+)\\b[^>]*\\bdata-slot=["']${escapedSlot}["'][^>]*>)([\\s\\S]*?)(<\\/\\2>)`,
        "gi",
      );
      assembled = assembled.replace(blockPattern, `$1${entry.html}$4`);
    }
  }
  return injectTargetIntoMiddlewareHtml(assembled, checkedTargetUrl);
}
