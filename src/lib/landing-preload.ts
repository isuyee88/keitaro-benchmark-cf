/**
 * landing-preload.ts —— Landing page: Preload（外部页面服务端预加载与 <base> 注入）。
 *
 * 语义对齐 Keitaro `Landing page: Preload`：
 * 1. 服务端安全拉取外部着陆页 HTML（仅抓 HTML 文档本身，不抓图片/样式；通过 isPublicHttpUrl SSRF 守卫）；
 * 2. 若文档尚无 <base> 标签，注入 `<base href="https://original_domain/" />`，确保相对路径资源从原站加载；
 * 3. 交由调用方调用 rewriteLandingCta() 替换 `{offer}` CTA 与 Offer 宏，原地 200 返回浏览器（URL 不变）。
 */
import { isPublicHttpUrl } from "./click-response";

const MAX_PRELOAD_HTML_BYTES = 1_048_576; // 1 MiB UTF-8，与 local HTML 上限一致
const PRELOAD_FETCH_TIMEOUT_MS = 5_000;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const encoder = new TextEncoder();

export type PreloadFetch = (input: string, init?: RequestInit) => Promise<Response>;

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** 校验 Preload 目标 URL：默认仅允许公网 HTTPS/HTTP；本地/回环测试地址由 allowLoopback 控制。 */
export function isAllowedPreloadUrl(rawUrl: string, allowLoopback = false): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (allowLoopback && LOOPBACK_HOSTS.has(parsed.hostname) && ["http:", "https:"].includes(parsed.protocol)) {
      return true;
    }
  } catch {
    return false;
  }
  return isPublicHttpUrl(rawUrl);
}

/**
 * 注入 `<base href="https://original_domain/" />`：
 * - 若文档已存在 `<base` 标签（忽略大小写），保持原样不重复插入；
 * - 否则优先插在 `<head...>` 紧邻其后；无 `<head>` 时插在文档开头。
 */
export function injectBaseHref(html: string, sourceUrl: string): string {
  if (/<base\b/i.test(html)) return html;
  let baseHref: string;
  try {
    baseHref = `${new URL(sourceUrl).origin}/`;
  } catch {
    return html;
  }
  const tag = `<base href="${escapeHtmlAttr(baseHref)}" />`;
  const headMatch = /<head\b[^>]*>/i.exec(html);
  if (headMatch && headMatch.index !== undefined) {
    const pos = headMatch.index + headMatch[0].length;
    return `${html.slice(0, pos)}${tag}${html.slice(pos)}`;
  }
  return `${tag}${html}`;
}

/**
 * 服务端安全抓取外部着陆页 HTML：
 * - 经 isAllowedPreloadUrl 守卫；
 * - 5s 超时 + 1 MiB UTF-8 字节上限；
 * - 非 2xx、非文本/HTML 或抓取异常返回 null（由调用方降级 404）。
 */
export async function fetchPreloadLandingHtml(
  sourceUrl: string,
  fetchImpl: PreloadFetch = fetch,
  opts: { allowLoopback?: boolean } = {},
): Promise<string | null> {
  if (!isAllowedPreloadUrl(sourceUrl, opts.allowLoopback)) return null;
  try {
    const upstream = await fetchImpl(sourceUrl, {
      method: "GET",
      redirect: "follow",
      headers: { Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8" },
      signal: AbortSignal.timeout(PRELOAD_FETCH_TIMEOUT_MS),
    });
    if (!upstream.ok) return null;
    if (upstream.url && !isAllowedPreloadUrl(upstream.url, opts.allowLoopback)) return null;
    const contentLength = Number(upstream.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > MAX_PRELOAD_HTML_BYTES) return null;
    const html = await upstream.text();
    if (encoder.encode(html).length > MAX_PRELOAD_HTML_BYTES) return null;
    return html;
  } catch {
    return null;
  }
}
