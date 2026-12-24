/**
 * Shared route helpers for progression analytics and diagnostic endpoints (#1746 C1-8).
 *
 * @module routes/progression-helpers
 */

import type { Env } from "../types";

export type AdminRateLimitOutcome = "allowed" | "rate_limited" | "limiter_unavailable";

/** Checks the dedicated per-admin rate limiter binding, failing closed on missing/invalid outcomes. */
export async function checkAdminRateLimit(env: Env, key: string): Promise<AdminRateLimitOutcome> {
  try {
    const result = await env.ADMIN_RATE_LIMITER.limit({ key });
    if (typeof result?.success !== "boolean") return "limiter_unavailable";
    return result.success ? "allowed" : "rate_limited";
  } catch {
    return "limiter_unavailable";
  }
}

/** Reads Cloudflare Workers version metadata when bound. */
export function readWorkerVersionMetadata(env: Env): { id: string; tag: string; timestamp: string } | null {
  const version = env.CF_VERSION_METADATA;
  return version ? { id: version.id, tag: version.tag, timestamp: version.timestamp } : null;
}
