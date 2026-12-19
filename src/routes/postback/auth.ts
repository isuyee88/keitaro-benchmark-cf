/**
 * Rate limiting and postback key authentication (per-network `npk_` keys + global `POSTBACK_KEY` fallback).
 *
 * @module routes/postback/auth
 */

import type { Context } from "hono";

import { safeEqual } from "../../lib/auth";
import { globalKeyMode, resolveNetworkByPostbackKey, sha256Hex } from "../../lib/network-postback-key";
import { isIpAllowedByCidrs, parseAllowedCidrs, verifyPostbackHmac } from "../../lib/postback-security";
import type { Env } from "../../types";
import type { PostbackEntityRef, PostbackResponders } from "./types";

/** Result of rate-limit and postback-key authentication. */
export type PostbackAuthOutcome =
  | { ok: true; authNetworkId: string | null; authEntity: PostbackEntityRef | undefined }
  | { ok: false; response: Response };

async function verifyPostbackSecret(
  env: Env,
  auth: string,
  viaQuery: boolean,
  responders: PostbackResponders,
): Promise<PostbackAuthOutcome> {
  let networkKey: Awaited<ReturnType<typeof resolveNetworkByPostbackKey>>;
  try {
    networkKey = await resolveNetworkByPostbackKey(env.DB, auth);
  } catch {
    return { ok: false, response: await responders.failServer(503, "postback auth unavailable") };
  }

  if (networkKey) {
    if (networkKey.status !== "active") {
      return {
        ok: false,
        response: await responders.rejectWith200(
          401,
          "inactive network postback key",
          "The network postback key is inactive or revoked.",
          { network_id: networkKey.networkId },
          { entityType: "network_id", entityId: networkKey.networkId },
        ),
      };
    }
    return {
      ok: true,
      authNetworkId: networkKey.networkId,
      authEntity: { entityType: "network_id", entityId: networkKey.networkId },
    };
  }

  if (!safeEqual(auth, env.POSTBACK_KEY)) {
    return {
      ok: false,
      response: await responders.rejectWith200(
        401,
        "invalid postback key",
        "Invalid postback key; postback was not recorded.",
      ),
    };
  }
  const mode = globalKeyMode(env.POSTBACK_GLOBAL_KEY_MODE);
  if (mode === "deny") {
    return {
      ok: false,
      response: await responders.rejectWith200(
        401,
        "global postback key disabled",
        "Global postback key is disabled; please use a network-specific postback key.",
      ),
    };
  }
  if (mode === "warn") console.warn("[postback] global key used", { via: viaQuery ? "query" : "header" });
  return { ok: true, authNetworkId: null, authEntity: undefined };
}

/** Enforces per-key+IP rate limits and authenticates network-specific or global postback keys. */
export async function authenticatePostbackRequest(
  c: Context<{ Bindings: Env }>,
  requestUrl: URL,
  sourceIp: string,
  responders: PostbackResponders,
): Promise<PostbackAuthOutcome> {
  const env = c.env;
  const headerKey = c.req.header("x-postback-key") || c.req.header("authorization");
  const queryKey = headerKey ? null : requestUrl.searchParams.get("key");
  const auth = headerKey || queryKey;

  const keyHash = auth ? (await sha256Hex(auth)).slice(0, 12) : "anon";
  const rl = await env.POSTBACK_RATE_LIMITER.limit({ key: `postback:${keyHash}:${sourceIp}` });
  if (!rl.success) {
    c.header("Retry-After", "60");
    return {
      ok: false,
      response: await responders.rejectWith200(429, "rate limited", "Rate limit exceeded; postback was not recorded.", {
        key_hash: keyHash,
      }),
    };
  }

  const allowedCidrs = parseAllowedCidrs(env.POSTBACK_ALLOWED_CIDRS);
  if (allowedCidrs.length > 0 && !isIpAllowedByCidrs(sourceIp, allowedCidrs)) {
    return {
      ok: false,
      response: await responders.rejectWith200(
        403,
        "postback ip not allowed",
        "Source IP is not in the postback allowlist.",
      ),
    };
  }

  const hmacSecret = env.POSTBACK_HMAC_SECRET?.trim();
  if (hmacSecret) {
    const presentedSig =
      c.req.header("x-postback-signature") ||
      requestUrl.searchParams.get("sig") ||
      requestUrl.searchParams.get("signature");
    if (!(await verifyPostbackHmac(hmacSecret, requestUrl, presentedSig))) {
      return {
        ok: false,
        response: await responders.rejectWith200(
          401,
          "invalid postback signature",
          "Invalid or missing postback HMAC signature.",
        ),
      };
    }
  }

  if (!auth) {
    return {
      ok: false,
      response: await responders.rejectWith200(
        401,
        "missing postback key",
        "Missing postback key (provide via x-postback-key header, authorization header, or ?key= query parameter).",
      ),
    };
  }

  if (queryKey) console.warn("[postback] deprecated query key used");
  return verifyPostbackSecret(env, auth, Boolean(queryKey), responders);
}
