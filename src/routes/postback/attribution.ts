/**
 * Click attribution resolution ladder (unified ID, Crockford Base32, D1 fallback, and legacy `ct3` tokens).
 *
 * @module routes/postback/attribution
 */

import { CLICK_ATTRIBUTION_MAX_WINDOW_MS } from "../../../shared/click-attribution";
import { resolveClickIdLookupKey } from "../../../shared/click-id";
import { readClickAttributionFallback } from "../../lib/attribution";
import { getClickAttribution } from "../../lib/click-context-store";
import { decodeOutboundSubIdToUuid } from "../../lib/crockford-base32";
import { createCt3 } from "../../lib/ct3";
import type { Ct3TokenPayload, Env } from "../../types";
import type { PostbackEntityRef, PostbackResponders } from "./types";

const ct3 = createCt3();

/** Maximum recovery budget (ms) for retrying a pending short-reference attribution lookup. */
export const ATTRIBUTION_LOOKUP_RECOVERY_MS = 5000;

/** Polling interval (ms) between attribution recovery retries. */
export const ATTRIBUTION_LOOKUP_RETRY_INTERVAL_MS = 250;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Re-reads pending click attribution within a bounded recovery budget. */
export async function readAttributionWithRecovery(
  env: Env,
  clickId: string,
  options: { budgetMs?: number; intervalMs?: number } = {},
): Promise<Awaited<ReturnType<typeof getClickAttribution>>> {
  const budgetMs = options.budgetMs ?? ATTRIBUTION_LOOKUP_RECOVERY_MS;
  const intervalMs = options.intervalMs ?? ATTRIBUTION_LOOKUP_RETRY_INTERVAL_MS;
  const deadline = Date.now() + budgetMs;
  let lookup = await getClickAttribution(env, clickId);
  while (lookup.status === "pending" && Date.now() < deadline) {
    await sleep(Math.min(intervalMs, Math.max(1, deadline - Date.now())));
    lookup = await getClickAttribution(env, clickId);
  }
  return lookup;
}

async function resolveExpiredClickFallback(
  env: Env,
  clickKey: string,
  rawClickId: string,
  conversionId: string,
  authEntity: PostbackEntityRef | undefined,
  responders: PostbackResponders,
): Promise<{ ok: true; clickPayload: Ct3TokenPayload } | { ok: false; response: Response }> {
  const fallback = await readClickAttributionFallback(env.DB, clickKey);
  if (fallback.status === "unavailable") {
    return {
      ok: false,
      response: await responders.failServer(
        503,
        "attribution storage unavailable",
        { click_id: rawClickId.slice(0, 256) },
        authEntity,
      ),
    };
  }
  if (fallback.status === "missing") {
    return {
      ok: false,
      response: await responders.rejectWith200(
        422,
        "attribution_context_expired",
        "Click attribution context has expired; conversion not recorded.",
        { click_id: rawClickId.slice(0, 256), conversion_id: conversionId },
        authEntity,
      ),
    };
  }
  return {
    ok: true,
    clickPayload: {
      clickId: clickKey,
      campaignId: fallback.record.campaignId,
      offerId: fallback.record.offerId,
      flowId: fallback.record.flowId,
      landingId: fallback.record.landingId,
      variant: "",
      sourceId: fallback.record.sourceId,
      issuedAt: fallback.record.clickAt,
      attributionLocked: true,
    },
  };
}

async function resolveStoredClickAttribution(
  env: Env,
  clickKey: string,
  rawClickId: string,
  conversionId: string,
  authEntity: PostbackEntityRef | undefined,
  responders: PostbackResponders,
): Promise<{ ok: true; clickPayload: Ct3TokenPayload } | { ok: false; response: Response }> {
  let lookup = await getClickAttribution(env, clickKey);
  if (lookup.status === "pending") lookup = await readAttributionWithRecovery(env, clickKey);
  if (lookup.status === "unavailable") {
    return {
      ok: false,
      response: await responders.failServer(
        503,
        "attribution storage unavailable",
        { click_id: rawClickId.slice(0, 256) },
        authEntity,
      ),
    };
  }
  if (lookup.status === "expired") {
    return resolveExpiredClickFallback(env, clickKey, rawClickId, conversionId, authEntity, responders);
  }
  if (lookup.status !== "captured") {
    const error =
      lookup.status === "pending"
        ? "attribution_pending_after_recovery"
        : "invalid_click_token_or_outside_attribution_window";
    return {
      ok: false,
      response: await responders.rejectWith200(
        422,
        error,
        lookup.status === "pending"
          ? "Click attribution is still pending after recovery window; conversion not recorded."
          : "Click ID was not found or is outside the attribution window; conversion not recorded.",
        { click_id: rawClickId.slice(0, 256), conversion_id: conversionId },
        authEntity,
      ),
    };
  }
  const record = lookup.record;
  return {
    ok: true,
    clickPayload: {
      clickId: clickKey,
      campaignId: record.campaignId,
      offerId: record.offerId,
      flowId: record.flowId,
      landingId: record.landingId,
      variant: "",
      sourceId: record.sourceId,
      issuedAt: record.capturedAt,
      attributionLocked: true,
    },
  };
}

/** Resolves an inbound `clickId` into a verified `Ct3TokenPayload` via DO, D1 fallback, or `ct3` verification. */
export async function resolvePostbackClickAttribution(
  env: Env,
  rawClickId: string,
  conversionId: string,
  authEntity: PostbackEntityRef | undefined,
  responders: PostbackResponders,
): Promise<{ ok: true; clickPayload: Ct3TokenPayload } | { ok: false; response: Response }> {
  const clickKey = resolveClickIdLookupKey(rawClickId) ?? decodeOutboundSubIdToUuid(rawClickId);
  if (clickKey) {
    return resolveStoredClickAttribution(env, clickKey, rawClickId, conversionId, authEntity, responders);
  }
  const clickPayload = await ct3.verify(
    rawClickId,
    env.CLICK_TOKEN_SECRET,
    env.CLICK_TOKEN_SECRET_PREVIOUS,
    CLICK_ATTRIBUTION_MAX_WINDOW_MS,
  );
  if (!clickPayload) {
    return {
      ok: false,
      response: await responders.rejectWith200(
        422,
        "invalid_click_token_or_outside_attribution_window",
        "Invalid click token or outside attribution window; conversion not recorded.",
        { click_id: rawClickId.slice(0, 256), conversion_id: conversionId },
        authEntity,
      ),
    };
  }
  return { ok: true, clickPayload };
}
