import { buildClickAttribution } from "../../shared/click-attribution";
import type { Env } from "../types";
import { encodeUuidToOutboundSubId } from "./crockford-base32";
import { acquireClickAttributionStub, writeClickAttribution } from "./click-context-store";

/** Outbound URL attribution facts; the click UUID stays the internal key. */
export interface OutboundAttribution {
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string;
  landingId: string;
  sourceId: string;
}

/** Schedules a best-effort task after the response, e.g. `executionCtx.waitUntil`. */
export type DeferTask = (task: Promise<unknown>) => void;

/**
 * Emits the outbound `subid`: a 26-char click reference plus its attribution record.
 * Mode `ct3` returns the legacy token unchanged and writes nothing (rollback switch).
 * Attribution persistence is best-effort: failures are logged, never blocking the redirect.
 * Callers on the 302 path must pass `defer` so a cold attribution shard cannot delay the click.
 */
export async function emitOutboundSubId(
  env: Env,
  attribution: OutboundAttribution,
  legacyToken: string,
  defer?: DeferTask,
): Promise<string> {
  if (env.OUTBOUND_SUBID_MODE === "ct3") return legacyToken;
  const subId = encodeUuidToOutboundSubId(attribution.clickId);
  const record = buildClickAttribution(attribution);
  // Only the fast shard lookup stays on the response path; the DO write itself is deferred so a
  // cold shard (hundreds of ms) can never delay the click.
  const stub = await acquireClickAttributionStub(env, record.clickId);
  const write = writeClickAttribution(stub, record).then((status) => {
    if (status !== "captured") console.warn({ event: "attribution_capture_failed", status });
  });
  if (defer) defer(write);
  else await write;
  return subId;
}
