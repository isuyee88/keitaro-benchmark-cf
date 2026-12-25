/**
 * Main click hot-path orchestrator (`executeClick`) coordinating config loading, IP reputation,
 * uniqueness, flow selection/traversal, and terminal response delivery.
 *
 * @module routes/click/execute
 */

import type { Context } from "hono";
import type { Ct3TokenPayload, Env } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import { loadDeliverySideEffectControlsCached } from "../../lib/landing-delivery-runtime";
import { extractClickRequestContextWithPrivacy, resolveIpHashSecret } from "../../lib/click-request-context";
import { isPrefetchRequest, prefetchIgnoredResponse } from "../../lib/prefetch-guard";
import { resolvePrivacyCollectionAllowed } from "../../lib/click-route-helpers";
import { newUnifiedClickId } from "../../../shared/click-id";
import { stableNetworkSignals } from "../../lib/click-id-signals";
import { extractDimensions } from "../../lib/dimensions";
import { visitorIdentity } from "../../lib/visitor-binding";
import { timedClickPhase as timed } from "../../lib/click-telemetry";
import type { LiveConfig } from "../../lib/live-config-cache";
import type { IpReputation } from "../../../shared/ip-reputation";
import { createClickRuntimeState, recordClickSystemLog, writeClickAnalytics } from "./telemetry";
import { awaitCarrierAndVisitorCode, startIpReputationAndCarrier, startT0IpPrefetch } from "./ip-reputation";
import { prepareParallelUniqueness, resolveClickUniqueness } from "./uniqueness";
import { buildCookieRecentVisits } from "./flow-selection";
import { executeFlowTraversal } from "./flow-traversal";
import { checkEntryStateAndBlocklist, loadEntryConfigPhase, validateEntryFlowAndCampaign } from "./entry-phase";
import { runDecisionAndDeliveryPhase } from "./decision-phase";
import { buildRequestProjectionPhase, type RequestProjectionResult } from "./request-projection";
import type {
  ClickDecisionContext,
  ClickDimensions,
  ClickExecutionOptions,
  ClickRuntimeState,
  ClickSystemLogEntry,
  RuntimeSettings,
} from "./types";

async function awaitIpdbAndDeliveryControls(
  state: ClickRuntimeState,
  campaignId: string,
  entryHasV2: boolean,
  ipdbTasks: ReturnType<typeof startIpReputationAndCarrier>,
) {
  const { env, c, options, timingOn } = state;
  let deliveryControlsError = false;
  const entryDeliveryTask = entryHasV2
    ? timed(timingOn, c, "delivery-ctrl", () => loadDeliverySideEffectControlsCached(env, campaignId)).catch(() => {
        deliveryControlsError = true;
        return null;
      })
    : Promise.resolve(null);
  const ipdbWaitStart =
    ipdbTasks.ipReputationEnabled &&
    (ipdbTasks.needsSyncIpReputation || ipdbTasks.botBudgeted) &&
    !state.ipReputationSettled
      ? performance.now()
      : undefined;
  const [ipReputation, entryDeliveryControls] = await Promise.all([ipdbTasks.ipdbTask, entryDeliveryTask]);
  if (ipdbTasks.botBudgeted && ipdbTasks.didBudgetTimeout()) {
    state.ipdbWaitMs = Math.max(
      0,
      Math.round(
        (ipdbTasks.getBudgetWaitedAt() ?? performance.now()) - (ipdbTasks.ipdbBudgetStartedAt ?? performance.now()),
      ),
    );
  } else if (ipdbWaitStart !== undefined && state.ipdbSettledAt !== undefined) {
    state.ipdbWaitMs = Math.max(0, Math.round(state.ipdbSettledAt - ipdbWaitStart));
  }
  if (ipReputation && options.onReputation) {
    try {
      options.onReputation(ipReputation);
    } catch {
      /* 观测回调不得影响点击/模拟结果。 */
    }
  }
  return { ipReputation, entryDeliveryControls, deliveryControlsError };
}

function buildClickDecisionContext(
  state: ClickRuntimeState,
  resolvedPayload: Ct3TokenPayload,
  live: LiveConfig,
  requestUrl: URL,
  ip: string,
  ua: string,
  clickId: string,
  dims: ClickDimensions,
  proj: RequestProjectionResult,
  privacyCollectionAllowed: boolean,
  entryHasV2: boolean,
  entryDeliveryControls: Awaited<ReturnType<typeof loadDeliverySideEffectControlsCached>> | null,
  entryStateTier: ClickDecisionContext["entryStateTier"],
  entryCampaignCfg: CampaignConfig | null,
  ipClassForRules: string | undefined,
  uniqueness: ClickDecisionContext["uniqueness"],
  logSystem: (entry: ClickSystemLogEntry) => void,
): ClickDecisionContext {
  const { env, c, timingOn, header } = state;
  let identityPromise: ReturnType<typeof visitorIdentity> | undefined;
  return {
    state,
    entryPayload: resolvedPayload,
    live,
    requestUrl,
    ip,
    ua,
    clickId,
    dims,
    isBot: proj.isBot,
    isBotFinal: proj.isBot,
    privacyCollectionAllowed,
    entryHasV2,
    entryDeliveryControls,
    entryStateTier,
    entryCampaignCfg,
    ipClassForRules,
    normalizedInput: proj.normalizedInput,
    flowInput: proj.flowInput,
    sourceId: proj.sourceId,
    subId: proj.subId,
    keyword: proj.keyword,
    clickCost: proj.clickCost,
    requestContext: proj.requestContext,
    collection: proj.collection,
    uniqueness,
    identity: () =>
      (identityPromise ??= visitorIdentity(header("cookie"), env.CLICK_TOKEN_SECRET, env.CLICK_TOKEN_SECRET_PREVIOUS)),
    sideEffectControlsFor: (campaignId: string) => {
      let pending = state.sideEffectControlsMemo.get(campaignId);
      if (!pending) {
        pending = timed(timingOn, c, "d1-side-effects", () => loadDeliverySideEffectControlsCached(env, campaignId));
        state.sideEffectControlsMemo.set(campaignId, pending);
      }
      return pending;
    },
    writeClick: (row) => writeClickAnalytics(state, row),
    recordClickSystemLog: logSystem,
  };
}

async function extractBlockedContextAndCheckRules(
  state: ClickRuntimeState,
  resolvedPayload: Ct3TokenPayload,
  entryCampaignCfg: CampaignConfig | null,
  runtime: RuntimeSettings,
  dims: ClickDimensions,
  ip: string,
  ua: string,
  ipReputation: IpReputation | null,
  clickId: string,
  logSystem: (entry: ClickSystemLogEntry) => void,
) {
  const { env, input } = state;
  const ipClassForRules =
    ipReputation && ipReputation.ipClass !== "unclassified" && !runtime.ipReputation?.observeOnly
      ? ipReputation.ipClass
      : undefined;
  const blockedRequestContext = await extractClickRequestContextWithPrivacy(
    { headers: input.headers, cf: input.cf },
    {
      ipMode: runtime.privacy?.ipMode ?? "full",
      ipHashSecret: runtime.privacy?.ipMode === "hash" ? resolveIpHashSecret(env) : undefined,
      ipOverride: input.ip,
      ipSource: input.ip ? "click_api_asserted" : "cloudflare_header",
    },
  );
  const blockResp = checkEntryStateAndBlocklist(
    state,
    resolvedPayload,
    entryCampaignCfg,
    runtime,
    dims,
    ip,
    ua,
    ipClassForRules,
    ipReputation,
    blockedRequestContext,
    clickId,
    logSystem,
  );
  return { ipClassForRules, blockedRequestContext, blockResp };
}

async function prepareValidatedClickEntry(
  state: ClickRuntimeState,
  entryPayload: Ct3TokenPayload,
  dims: ClickDimensions,
  ip: string,
  ua: string,
  clickId: string,
  logSystem: (entry: ClickSystemLogEntry) => void,
) {
  const { c, header } = state;
  const t0Handle = startT0IpPrefetch(state, ip, entryPayload.campaignId);
  const cfgPhase = await loadEntryConfigPhase(state, entryPayload, logSystem);
  if (!cfgPhase.ok) return { ok: false as const, response: cfgPhase.response };
  const { entryPayload: resolvedPayload, live, entryTokenOffer, entryCampaignCfg, entryFlows, runtime } = cfgPhase;
  if (runtime.main.ignorePrefetch && isPrefetchRequest(header)) {
    return { ok: false as const, response: prefetchIgnoredResponse() };
  }
  const invalidEntry = validateEntryFlowAndCampaign(state, resolvedPayload, entryCampaignCfg, entryFlows, logSystem);
  if (invalidEntry) return { ok: false as const, response: invalidEntry };

  const privacyCollectionAllowed = resolvePrivacyCollectionAllowed(runtime.privacy, header);
  const ipdbTasks = startIpReputationAndCarrier(state, ip, ua, runtime, entryCampaignCfg, entryFlows, t0Handle);
  const preflight = await prepareParallelUniqueness(
    state,
    resolvedPayload,
    entryCampaignCfg,
    entryFlows,
    runtime,
    dims,
    ip,
    ua,
    privacyCollectionAllowed,
  );
  const { ipReputation, entryDeliveryControls, deliveryControlsError } = await awaitIpdbAndDeliveryControls(
    state,
    resolvedPayload.campaignId,
    preflight.entryHasV2,
    ipdbTasks,
  );
  if (deliveryControlsError || entryDeliveryControls?.status === "partial") {
    return {
      ok: false as const,
      response: c.json({ ok: false, status: 503, error: "Live delivery authorization unavailable" }, 503),
    };
  }
  const { ipClassForRules, blockedRequestContext, blockResp } = await extractBlockedContextAndCheckRules(
    state,
    resolvedPayload,
    entryCampaignCfg,
    runtime,
    dims,
    ip,
    ua,
    ipReputation,
    clickId,
    logSystem,
  );
  if (blockResp) return { ok: false as const, response: blockResp };
  return {
    ok: true as const,
    resolvedPayload,
    live,
    entryTokenOffer,
    entryCampaignCfg,
    entryFlows,
    runtime,
    privacyCollectionAllowed,
    ipdbTasks,
    preflight,
    ipReputation,
    entryDeliveryControls,
    ipClassForRules,
    blockedRequestContext,
  };
}

async function buildProjectedDecisionContext(
  state: ClickRuntimeState,
  entry: Extract<Awaited<ReturnType<typeof prepareValidatedClickEntry>>, { ok: true }>,
  dims: ClickDimensions,
  ip: string,
  ua: string,
  clickId: string,
  logSystem: (entry: ClickSystemLogEntry) => void,
) {
  const { input } = state;
  const {
    resolvedPayload,
    live,
    entryCampaignCfg,
    runtime,
    privacyCollectionAllowed,
    ipdbTasks,
    preflight,
    ipReputation,
    entryDeliveryControls,
    ipClassForRules,
    blockedRequestContext,
  } = entry;
  const proj = await buildRequestProjectionPhase(
    state,
    resolvedPayload,
    live,
    entryCampaignCfg,
    runtime,
    dims,
    ip,
    ua,
    ipReputation,
    ipClassForRules,
    blockedRequestContext,
  );
  const uniqueness = await resolveClickUniqueness(
    state,
    preflight,
    resolvedPayload,
    entryDeliveryControls,
    privacyCollectionAllowed,
    (input.cf as Record<string, unknown> | undefined)?.colo,
    ip,
    ua,
  );
  state.mark("post-uniqueness");
  const { mobileCarrier, visitorCode } = await awaitCarrierAndVisitorCode(state, ipdbTasks);
  if (mobileCarrier && !proj.requestContext.mobileOperator) proj.requestContext.mobileOperator = mobileCarrier;
  if (visitorCode && !proj.collection.context.visitorCode) proj.collection.context.visitorCode = visitorCode;
  const ctx = buildClickDecisionContext(
    state,
    resolvedPayload,
    live,
    input.url,
    ip,
    ua,
    clickId,
    dims,
    proj,
    privacyCollectionAllowed,
    preflight.entryHasV2,
    entryDeliveryControls,
    preflight.entryStateTier,
    entryCampaignCfg,
    ipClassForRules,
    uniqueness,
    logSystem,
  );
  return { ctx, uniqueness };
}

/**
 * Runs the canonical click hot path for browser tracking (`/c/:token`) and authenticated Click API requests.
 *
 * @param c Hono request context.
 * @param entryPayload Verified inbound token payload or public campaign synthetic payload.
 * @param options Optional execution overrides (`input`, `onDecision`, `dryRun`, etc.).
 * @returns HTTP response (302 redirect, Landing HTML, action payload, or 4xx/5xx JSON error).
 */
export async function executeClick(
  c: Context<{ Bindings: Env }>,
  entryPayload: Ct3TokenPayload,
  options: ClickExecutionOptions = {},
): Promise<Response> {
  const state = createClickRuntimeState(c, options);
  const { env, input, header } = state;
  state.mark("start");
  const ua = header("user-agent");
  const ip = input.ip || header("cf-connecting-ip") || header("x-forwarded-for").split(",")[0]?.trim() || "0.0.0.0";
  const clickId =
    env.CLICK_ID_FORMAT === "unified" ? await newUnifiedClickId(stableNetworkSignals(input.cf)) : crypto.randomUUID();
  const dims = extractDimensions(
    ua,
    typeof input.cf?.country === "string" ? input.cf.country : undefined,
    input.url,
    header("referer"),
  );
  const logSystem = (entry: ClickSystemLogEntry) => recordClickSystemLog(state, input.url, ip, ua, dims, entry);
  if (!env.DB && ["prod", "staging"].includes(env.ENVIRONMENT))
    return c.json({ ok: false, status: 503, error: "Live routing storage unavailable" }, 503);

  const entry = await prepareValidatedClickEntry(state, entryPayload, dims, ip, ua, clickId, logSystem);
  if (!entry.ok) return entry.response;
  const { ctx, uniqueness } = await buildProjectedDecisionContext(state, entry, dims, ip, ua, clickId, logSystem);
  const traversal = await executeFlowTraversal(
    ctx,
    entry.runtime,
    entry.entryFlows,
    entry.entryTokenOffer,
    entry.ipReputation,
    entry.blockedRequestContext,
    buildCookieRecentVisits(uniqueness),
  );
  return traversal.ok
    ? runDecisionAndDeliveryPhase(ctx, entry.runtime, traversal.terminal, traversal.parents, traversal.entryKernelRoute)
    : traversal.response;
}
