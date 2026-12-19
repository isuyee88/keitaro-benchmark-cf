/**
 * @module src/lib/prefetch-guard
 * Detects browser speculative prefetch / prerender / link-preview requests so click tracking
 * honors `main.ignorePrefetch` without polluting click counts or triggering downstream redirects.
 */

const PREFETCH_TOKEN_RE = /\b(prefetch|prerender|preview)\b/i;

/**
 * Returns `true` when request headers indicate a browser speculative prefetch, prerender, or link preview.
 * Covers standard `Sec-Purpose`, legacy `Purpose` / `X-Purpose` (Safari/Chrome), and `X-Moz` (Firefox).
 */
export function isPrefetchRequest(getHeader: (name: string) => string | undefined): boolean {
  const secPurpose = getHeader("sec-purpose");
  if (secPurpose && PREFETCH_TOKEN_RE.test(secPurpose)) return true;

  const purpose = getHeader("purpose");
  if (purpose && PREFETCH_TOKEN_RE.test(purpose)) return true;

  const xPurpose = getHeader("x-purpose");
  if (xPurpose && PREFETCH_TOKEN_RE.test(xPurpose)) return true;

  const xMoz = getHeader("x-moz");
  if (xMoz && /\bprefetch\b/i.test(xMoz)) return true;

  return false;
}

/**
 * Builds the `204 No Content` response returned when `main.ignorePrefetch` short-circuits a click.
 */
export function prefetchIgnoredResponse(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "Cache-Control": "no-store",
      "X-Click-Ignored": "prefetch",
    },
  });
}
