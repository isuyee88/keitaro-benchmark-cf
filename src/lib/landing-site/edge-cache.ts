/**
 * landing-site/edge-cache.ts —— Workers Cache API (`caches.default`) 与 HTTP ETag/304 公共辅助。
 *
 * 用于 `/lp/media/*` 与 `/lp/site/:landingId/*`（非 HTML 静态资产）的边缘缓存，
 * 显著降低 R2 Class B 读操作与 KV 读额度消耗。
 */

export function getEdgeCache(): Cache | null {
  if (typeof caches === "undefined") return null;
  const candidate = (caches as unknown as { default?: Cache }).default;
  return candidate && typeof candidate.match === "function" && typeof candidate.put === "function" ? candidate : null;
}

/**
 * 将 Workers Cache API (`caches.default.match`) 返回的只读响应包装为可写 Headers 的新 Response，
 * 避免上游 Hono `timing()` 等中间件追加 `Server-Timing` 等响应头时触发
 * `TypeError: Can't modify immutable headers.`。
 */
export function cloneMutableResponse(response: Response): Response {
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
  });
}

export async function matchEdgeCache(cache: Cache | null, cacheKey: Request): Promise<Response | undefined> {
  if (!cache) return undefined;
  const cached = await cache.match(cacheKey).catch(() => undefined);
  return cached ? cloneMutableResponse(cached) : undefined;
}

export function formatQuotedEtag(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('W/"') && trimmed.endsWith('"')) return trimmed;
  const unwrapped = trimmed.replace(/^"+|"+$/g, "");
  return unwrapped ? `"${unwrapped}"` : null;
}

function normalizeEtagForWeakCompare(tag: string): string {
  return tag
    .trim()
    .replace(/^W\//i, "")
    .replace(/^"+|"+$/g, "");
}

/** RFC 9110 §13.1.2 弱比对：支持 `*` 与逗号分隔的多个 ETag。 */
export function matchesIfNoneMatch(headerValue: string | null | undefined, etag: string | null | undefined): boolean {
  if (!headerValue || !etag) return false;
  const target = normalizeEtagForWeakCompare(etag);
  if (!target) return false;
  for (const part of headerValue.split(",")) {
    const token = part.trim();
    if (!token) continue;
    if (token === "*") return true;
    if (normalizeEtagForWeakCompare(token) === target) return true;
  }
  return false;
}

export function buildEdgeCacheKey(requestUrl: string, canonicalPath: string): Request {
  const normalized = new URL(canonicalPath, requestUrl);
  normalized.search = "";
  normalized.hash = "";
  return new Request(normalized.toString(), { method: "GET" });
}

export function scheduleEdgeCachePut(
  ctxHolder: { executionCtx?: { waitUntil: (promise: Promise<unknown>) => void } },
  cache: Cache | null,
  cacheKey: Request,
  response: Response,
): void {
  if (!cache || response.status !== 200) return;
  const task = cache.put(cacheKey, response.clone()).catch(() => undefined);
  try {
    const execCtx = ctxHolder.executionCtx;
    if (execCtx && typeof execCtx.waitUntil === "function") {
      execCtx.waitUntil(task);
      return;
    }
  } catch {
    // Hono 在无 ExecutionContext 的单测环境下访问 c.executionCtx 会抛错，降级为后台静默写入。
  }
  void task;
}
