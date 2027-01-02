/**
 * Visitor history, `uc` uniqueness cookie signing, and async `markFlowSeen` helpers.
 *
 * @module routes/click/uniqueness-cookies
 */

import type { Context } from "hono";
import type { Ct3TokenPayload, Env } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import { matchBlockingRule } from "../../lib/list-rules";
import type { DeliverySideEffectControls } from "../../lib/landing-delivery-runtime";
import { mergeUniquenessState, signUniquenessCookieHeader } from "../../lib/uniqueness-cookie";
import { buildClickVisitorHistorySetCookie, readClickVisitorHistory } from "../../lib/click-visitor-history";
import { zeroDoHotPathEnabled } from "../../lib/sticky-binding-cookie";
import { globalShardName } from "../../lib/uniqueness";
import type {
  ClickDimensions,
  ClickRuntimeState,
  ClickUniquenessState,
  FlowSelectionResult,
  GlobalUniqueShardStub,
  RuntimeSettings,
} from "./types";

/**
 * Schedules `markFlowSeen` writes on `UNIQUE_DO` via `waitUntil` for newly seen entry flows.
 *
 * @param c Hono request context.
 * @param uniqueness Resolved uniqueness state.
 * @param entryCampaignId Entry campaign ID.
 * @param parents Parent transfer selections.
 * @param terminalCampaignId Terminal campaign ID.
 * @param selectedFlowId Terminal selected flow ID.
 * @param ip Client IP address.
 * @param ua User-Agent string.
 */
export function markSelectedFlowsSeen(
  c: Context<{ Bindings: Env }>,
  uniqueness: ClickUniquenessState,
  entryCampaignId: string,
  parents: readonly FlowSelectionResult[],
  terminalCampaignId: string,
  selectedFlowId: string | undefined,
  ip: string,
  ua: string,
): void {
  const { uniqueStub, shortCircuitedByCookie, streamPerFlow, ttlMs } = uniqueness;
  if (!uniqueStub || shortCircuitedByCookie || typeof uniqueStub.markFlowSeen !== "function") return;
  const markFlowSeen = uniqueStub.markFlowSeen.bind(uniqueStub);
  for (const entered of [
    ...parents.map((parent) => ({ campaignId: parent.payload.campaignId, flowId: parent.selectedFlow?.flowId })),
    { campaignId: terminalCampaignId, flowId: selectedFlowId },
  ]) {
    if (entered.campaignId !== entryCampaignId || !entered.flowId || streamPerFlow[entered.flowId] !== true) {
      continue;
    }
    const task = markFlowSeen(entered.flowId, ip, ua, { ttlMs }).catch(() => {});
    try {
      c.executionCtx.waitUntil(task);
    } catch {
      /* 无执行上下文的测试环境：promise 已自吞错误。 */
    }
  }
}

function isVisitorHistoryAuthorized(
  state: ClickRuntimeState,
  runtime: RuntimeSettings,
  privacyCollectionAllowed: boolean,
  entryHasV2: boolean,
  entryDeliveryControls: DeliverySideEffectControls | null,
  parents: readonly FlowSelectionResult[],
  terminal: FlowSelectionResult,
): boolean {
  const { env, options } = state;
  if (options.dryRun || !privacyCollectionAllowed || !env.VISITOR_COOKIE_SECRET) return false;
  if (runtime.main.trackingCookies !== true) return false;
  if (!parents.every((parent) => parent.historyAllowed) || !terminal.historyAllowed) return false;
  if (!entryHasV2) return true;
  const firstFlowId = (parents[0] ?? terminal).selectedFlow?.flowId;
  return (
    entryDeliveryControls?.status === "ok" &&
    entryDeliveryControls.privacy === true &&
    entryDeliveryControls.cookies === true &&
    Boolean(firstFlowId) &&
    entryDeliveryControls.collectingFlowIds.includes(firstFlowId!)
  );
}

async function appendVisitorHistoryCookieIfAuthorized(
  state: ClickRuntimeState,
  runtime: RuntimeSettings,
  privacyCollectionAllowed: boolean,
  entryHasV2: boolean,
  entryDeliveryControls: DeliverySideEffectControls | null,
  parents: readonly FlowSelectionResult[],
  terminal: FlowSelectionResult,
  requestUrl: URL,
  visit?: { campaignId: string; offerId?: string; landingId?: string },
): Promise<void> {
  if (
    !visit ||
    !isVisitorHistoryAuthorized(
      state,
      runtime,
      privacyCollectionAllowed,
      entryHasV2,
      entryDeliveryControls,
      parents,
      terminal,
    )
  ) {
    return;
  }
  const { c, env, input } = state;
  const visitorHistoryCtx = await readClickVisitorHistory(env, requestUrl, input.headers, {
    allowCollectingData: privacyCollectionAllowed,
    honorGpc: runtime.privacy?.honorGpc,
  });
  if (!visitorHistoryCtx.enabled) return;
  const vhHeader = await buildClickVisitorHistorySetCookie(
    env,
    visitorHistoryCtx,
    visit,
    requestUrl.protocol === "https:",
  );
  if (vhHeader) c.header("Set-Cookie", vhHeader, { append: true });
}

/**
 * Appends signed visitor history and `uc` uniqueness cookies to the response when authorized.
 *
 * @param state Per-request runtime state.
 * @param uniqueness Resolved uniqueness state.
 * @param entryPayload Entry token payload.
 * @param selectedFlowId Selected flow ID.
 * @param runtime Runtime settings snapshot.
 * @param privacyCollectionAllowed Whether privacy settings permit data collection.
 * @param entryHasV2 Whether entry campaign has v2 flows.
 * @param entryDeliveryControls Entry delivery side-effect controls.
 * @param parents Parent transfer selections.
 * @param terminal Terminal flow selection.
 * @param requestUrl Parsed request URL.
 * @param visit Optional visit record for visitor history cookie.
 */
export async function appendUniquenessAndHistoryCookies(
  state: ClickRuntimeState,
  uniqueness: ClickUniquenessState,
  entryPayload: Ct3TokenPayload,
  selectedFlowId: string | undefined,
  runtime: RuntimeSettings,
  privacyCollectionAllowed: boolean,
  entryHasV2: boolean,
  entryDeliveryControls: DeliverySideEffectControls | null,
  parents: readonly FlowSelectionResult[],
  terminal: FlowSelectionResult,
  requestUrl: URL,
  visit?: { campaignId: string; offerId?: string; landingId?: string },
): Promise<void> {
  const { c, env, options } = state;
  await appendVisitorHistoryCookieIfAuthorized(
    state,
    runtime,
    privacyCollectionAllowed,
    entryHasV2,
    entryDeliveryControls,
    parents,
    terminal,
    requestUrl,
    visit,
  );
  const controlsPrivacyDenied = entryDeliveryControls?.status !== "partial" && entryDeliveryControls?.privacy === false;
  if (
    options.dryRun ||
    !privacyCollectionAllowed ||
    controlsPrivacyDenied ||
    uniqueness.shortCircuitedByCookie ||
    !env.CLICK_TOKEN_SECRET
  ) {
    return;
  }
  const nextState = mergeUniquenessState(
    uniqueness.cookieState,
    entryPayload.campaignId,
    selectedFlowId,
    Math.max(1, Math.round((uniqueness.ttlMs ?? 86_400_000) / 1000)),
    Date.now(),
    entryPayload.offerId && entryPayload.offerId !== "" ? entryPayload.offerId : undefined,
  );
  const cookieHeader = await signUniquenessCookieHeader(nextState, env.CLICK_TOKEN_SECRET);
  if (cookieHeader) c.header("Set-Cookie", cookieHeader, { append: true });
}

/**
 * Evaluates non-IP campaign blocking rules before parallel DO uniqueness checks.
 *
 * @param state Per-request runtime state.
 * @param entryCampaignCfg Entry campaign configuration.
 * @param entryBlacklist Campaign blacklist entries.
 * @param entryWhitelist Campaign whitelist entries.
 * @param entryUsesIpClassList Whether any rule inspects IP class.
 * @param dims Extracted click dimensions.
 * @param ip Client IP address.
 * @param ua User-Agent header.
 * @returns Matched rule or `null` when allowed or deferred.
 */
export function preCheckNonIpBlockRule(
  state: ClickRuntimeState,
  entryCampaignCfg: CampaignConfig | null,
  entryBlacklist: NonNullable<CampaignConfig["blacklist"]>,
  entryWhitelist: NonNullable<CampaignConfig["whitelist"]>,
  entryUsesIpClassList: boolean,
  dims: ClickDimensions,
  ip: string,
  ua: string,
) {
  if (entryUsesIpClassList) return null;
  const params = state.input.url.searchParams;
  return matchBlockingRule(
    { listMode: entryCampaignCfg?.listMode ?? "blacklist", blacklist: entryBlacklist, whitelist: entryWhitelist },
    {
      ip,
      country: dims.country,
      ua,
      referrer: dims.referrer,
      ipClass: undefined,
      subId1: params.get("sub_id_1") ?? params.get("sub1") ?? undefined,
      subId2: params.get("sub_id_2") ?? params.get("sub2") ?? undefined,
      subId3: params.get("sub_id_3") ?? params.get("sub3") ?? undefined,
    },
  );
}

/**
 * Builds the lazy `GLOBAL_UNIQUE_DO` check closure for an inbound click.
 */
export function createGlobalUniqueChecker(
  env: Env,
  ip: string,
  ua: string,
  colo: unknown,
  ttlMs: number | undefined,
): () => Promise<boolean | null> {
  if (zeroDoHotPathEnabled(env)) return () => Promise.resolve(null);
  return () =>
    env.GLOBAL_UNIQUE_DO
      ? (
          env.GLOBAL_UNIQUE_DO.get(
            env.GLOBAL_UNIQUE_DO.idFromName(globalShardName(ip, ua, String(colo ?? ""), env.UNIQUE_SCOPE)),
          ) as unknown as GlobalUniqueShardStub
        )
          .isUnique(ip, ua, { ttlMs })
          .then((result) => result.isUnique)
          .catch(() => null)
      : Promise.resolve(null);
}
