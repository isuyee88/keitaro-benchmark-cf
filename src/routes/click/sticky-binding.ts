/**
 * @module src/routes/click/sticky-binding
 * #1947 Phase 2: Cookie-based sticky flow binding helper for ZERO_DO_HOT_PATH mode.
 */
import type { Ct3TokenPayload } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import type { FlowConfig } from "../../lib/flow-config";
import type { DeliverySideEffectControls } from "../../lib/landing-delivery-runtime";
import {
  signStickyBindingCookie,
  verifyStickyBindingCookie,
  zeroDoHotPathEnabled,
} from "../../lib/sticky-binding-cookie";
import { bindingTtlSeconds } from "../../lib/visitor-binding";
import type { ClickDecisionContext, ClickRuntimeState, RuntimeSettings, UniqueStub } from "./types";

function isSideEffectBindingAllowed(sideEffectControls: DeliverySideEffectControls | null): boolean {
  if (!sideEffectControls) return true;
  if (sideEffectControls.status === "partial") return false;
  return sideEffectControls.privacy !== false && sideEffectControls.cookies !== false;
}

export function isVisitorBindingEnabled(
  env: ClickRuntimeState["env"],
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig | null,
  forcedFlow: FlowConfig | undefined,
  uniqueStub: UniqueStub | null,
  runtime: RuntimeSettings,
  sideEffectControls: DeliverySideEffectControls | null,
  rotation: string,
): boolean {
  const zeroDo = zeroDoHotPathEnabled(env);
  const blocked =
    Boolean(payload.flowId) || Boolean(forcedFlow) || (!uniqueStub && !zeroDo) || !runtime.main.trackingCookies;
  if (blocked || rotation !== "weighted") return false;
  if (!campaignCfg?.bindingGeneration || campaignCfg.campaignId !== payload.campaignId) return false;
  if (!isSideEffectBindingAllowed(sideEffectControls)) return false;
  return campaignCfg.bindVisitors === "s" || campaignCfg.bindVisitors === "sl" || campaignCfg.bindVisitors === "slo";
}

/**
 * Resolves visitor sticky flow binding purely via HMAC-SHA256 `__kcf_sb` cookie (0 DO calls).
 */
export async function resolveCookieStickyBindingRegular(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig,
  eligible: readonly FlowConfig[],
  pickedRegular: FlowConfig | null,
): Promise<FlowConfig | null> {
  const { state, privacyCollectionAllowed, requestUrl } = ctx;
  const { env, c } = state;
  const existing = await verifyStickyBindingCookie(
    state.header("cookie"),
    env.CLICK_TOKEN_SECRET,
    undefined,
    env.CLICK_TOKEN_SECRET_PREVIOUS,
  );
  const generationMatches = !campaignCfg.bindingGeneration || existing?.g === campaignCfg.bindingGeneration;
  const bound =
    existing && existing.c === payload.campaignId && generationMatches
      ? eligible.find((f) => f.flowId === existing.f)
      : undefined;
  const chosen = bound ?? pickedRegular;
  if (chosen && privacyCollectionAllowed) {
    const cookieHeader = await signStickyBindingCookie(
      {
        c: payload.campaignId,
        f: chosen.flowId,
        g: campaignCfg.bindingGeneration ?? undefined,
        o: chosen.offerId || undefined,
        l: chosen.landingId || undefined,
      },
      env.CLICK_TOKEN_SECRET,
      { secure: requestUrl.protocol === "https:", ttlSeconds: bindingTtlSeconds(campaignCfg.cookiesTtl) },
    );
    if (cookieHeader) c.header("Set-Cookie", cookieHeader, { append: true });
  }
  return chosen;
}
