import { buildClickAttribution } from "../../shared/click-attribution";
import type { Env } from "../types";
import { encodeUuidToOutboundSubId } from "./crockford-base32";
import { putClickAttribution } from "./click-context-store";

/** Outbound URL attribution facts; the click UUID stays the internal key. */
export interface OutboundAttribution {
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string;
  landingId: string;
  sourceId: string;
}

/**
 * Emits the outbound `subid`: a 26-char click reference plus its attribution record.
 * Mode `ct3` returns the legacy token unchanged and writes nothing (rollback switch).
 * Attribution persistence is best-effort: failures are logged, never blocking the redirect.
 */
export async function emitOutboundSubId(
  env: Env,
  attribution: OutboundAttribution,
  legacyToken: string,
): Promise<string> {
  if (env.OUTBOUND_SUBID_MODE === "ct3") return legacyToken;
  const subId = encodeUuidToOutboundSubId(attribution.clickId);
  const status = await putClickAttribution(env, buildClickAttribution(attribution));
  if (status !== "captured") console.warn({ event: "attribution_capture_failed", status });
  return subId;
}
