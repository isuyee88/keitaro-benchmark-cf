/**
 * Scanner/crawler probe path filter shared by full control-plane (`src/app.ts`)
 * and slim data-plane (`src/app-click.ts`) routers.
 *
 * @module lib/probe-guard
 */

import type { Env } from "../types";
import { isAssetPath } from "./host-policy";

const ALLOWED_STATIC_ROOT_FILES = new Set(["/robots.txt", "/sitemap.xml", "/manifest.json", "/favicon.ico"]);
const HIDDEN_DOT_SEGMENT_RE = /(?:^|\/)\.(?!well-known(?:\/|$))/i;
const DEBUG_ENDPOINT_PROBE_RE =
  /(?:^|\/)(?:_profiler|_debugbar|__debug__|debug\/(?:vars|pprof|requests|events|default|config)|pprof|phpinfo|server-status|server-info|actuator|telescope|jolokia|elmah\.axd|trace\.axd|heapdump|threaddump|bedrock-?runtime|foundation-models|invoke)(?:\/|$)/i;
const PROBE_EXTENSION_RE =
  /\.(?:php|env|md|json|xml|yml|yaml|txt|map|sql|bak|ini|log|conf|config|cgi|asp|aspx|jsp|sh|py|rb|pl|tar|gz|zip|rar|7z)$/i;
const VITE_DEV_MODULE_PREFIXES = [
  "/web/src/",
  "/shared/",
  "/.wrangler/vite-cache/",
  "/node_modules/",
  "/@fs/",
  "/@id/",
];

/** Returns true for Vite dev-server module requests in local development environments. */
export function isLocalViteDevModuleRequest(url: URL, env: Env): boolean {
  const isLocalHost = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (!isLocalHost && env.ENVIRONMENT !== "local-fixture") return false;
  return VITE_DEV_MODULE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

/**
 * Identifies scanner/crawler probe paths (`/.env`, `/_profiler`, `/wp-*`, `.php`, etc.) so they
 * can be rejected with a fast 404 before invoking Host Policy, D1/KV, `ASSETS`, or `ADMIN_WORKER`.
 */
export function isLikelyProbeNotFoundPath(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  if (ALLOWED_STATIC_ROOT_FILES.has(lower) || isAssetPath(pathname)) return false;
  if (
    HIDDEN_DOT_SEGMENT_RE.test(lower) ||
    DEBUG_ENDPOINT_PROBE_RE.test(lower) ||
    lower.startsWith("/@id/") ||
    lower.startsWith("/wp-")
  ) {
    return true;
  }
  return PROBE_EXTENSION_RE.test(lower);
}
