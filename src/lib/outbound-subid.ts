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
 * `dryRun`（Simulate traffic）在 DO acquire 前短路：仍返回 26 字符纯编码，但不解析/写入归因 DO。
 * Attribution persistence is best-effort: failures are logged, never blocking the redirect.
 * `defer` is required: the DO write must never sit on the click response path.
 */
export async function emitOutboundSubId(
  env: Env,
  attribution: OutboundAttribution,
  legacyToken: string,
  defer: DeferTask,
  dryRun = false,
): Promise<string> {
  if (env.OUTBOUND_SUBID_MODE === "ct3") return legacyToken;
  const subId = encodeUuidToOutboundSubId(attribution.clickId);
  // #530：dry-run 不触 DO——跳过 attributionStub acquire（真实 get）与 putAttribution（真实写入）。
  if (dryRun) return subId;
  const record = buildClickAttribution(attribution);
  // Only the fast shard lookup stays on the response path; the DO write itself is deferred so a
  // cold shard (hundreds of ms) can never delay the click.
  const stub = await acquireClickAttributionStub(env, record.clickId);
  const write = writeClickAttribution(stub, record).then((status) => {
    if (status !== "captured") console.warn({ event: "attribution_capture_failed", status });
  });
  defer(write);
  return subId;
}
