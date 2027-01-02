/**
 * Cookie, Server-Timing, and landing telemetry helpers for v2/independent flow delivery.
 *
 * @module routes/click/delivery-v2-headers
 */

import type { Ct3TokenPayload } from "../../types";
import type { FlowConfig } from "../../lib/flow-config";
import type { DeliveryRuntimeResult } from "../../lib/landing-delivery-runtime";
import type { IndependentRuntimeResult } from "../../lib/independent-runtime";
import { buildFirstPartyClickCookie } from "../../lib/attribution-extractor";
import { zeroDoHotPathEnabled } from "../../lib/sticky-binding-cookie";
import { visitorCookie } from "../../lib/visitor-binding";
import { injectLandingTelemetryResponse } from "../../lib/landing-telemetry-hook";
import type { ClickDecisionContext, RuntimeSettings } from "./types";

export type PreparedV2Entry =
  { kind: "v2"; result: DeliveryRuntimeResult } | { kind: "legacy"; result: IndependentRuntimeResult };

export interface V2CookieBinding {
  browser: { visitorKey: string; token: string } | null;
  targetBinding: unknown;
}

export function appendV2CookiesAndTiming(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  selectedFlow: FlowConfig,
  binding: V2CookieBinding,
  finalCookies: boolean,
  workerMsV2: number,
): void {
  const { state, clickId, privacyCollectionAllowed, uniqueness } = ctx;
  const { c } = state;
  if (binding.browser && binding.targetBinding && finalCookies && privacyCollectionAllowed) {
    c.header("Set-Cookie", visitorCookie(binding.browser.token), { append: true });
  }
  const hasUnique = Boolean(uniqueness.uniqueStub) || zeroDoHotPathEnabled(state.env);
  if (
    runtime.main.trackingCookies &&
    hasUnique &&
    selectedFlow.collectClicks !== false &&
    finalCookies &&
    privacyCollectionAllowed
  ) {
    const kcfCookie = buildFirstPartyClickCookie(clickId, { secure: ctx.requestUrl.protocol === "https:" });
    if (kcfCookie) c.header("Set-Cookie", kcfCookie, { append: true });
    c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
  }
  c.header("Server-Timing", `worker;dur=${workerMsV2.toFixed(1)}`);
}

export async function maybeInjectV2LandingTelemetry(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  selectedFlow: FlowConfig,
  prepared: PreparedV2Entry,
): Promise<Response> {
  if (!prepared.result.ok) throw new Error("unreachable");
  const finalObserve = prepared.kind !== "v2" || prepared.result.deliveryControls?.observe === true;
  const { result } = prepared;
  if (
    !result.landingId ||
    result.url ||
    ctx.state.options.dryRun ||
    !ctx.privacyCollectionAllowed ||
    !ctx.uniqueness.canCollectClick ||
    selectedFlow.collectClicks === false ||
    !finalObserve
  ) {
    return result.response;
  }
  const { sub_id_1: subId1, sub_id_2: subId2 } = ctx.normalizedInput.canonical;
  return injectLandingTelemetryResponse(result.response, {
    secret: ctx.state.env.TELEMETRY_SIGNING_SECRET,
    clickId: ctx.clickId,
    campaignId: payload.campaignId,
    sourceId: ctx.sourceId,
    siteIdFields: { subId1, subId2, source: ctx.sourceId },
  });
}
