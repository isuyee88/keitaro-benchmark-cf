/**
 * Edge cookie-first uniqueness evaluation and Durable Object uniqueness checks.
 *
 * @module routes/click/uniqueness
 */

import type { Ct3TokenPayload, Env } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import type { FlowConfig } from "../../lib/flow-config";
import type { DeliverySideEffectControls } from "../../lib/landing-delivery-runtime";
import { classifyCampaignClickTier } from "../../lib/click-state-tier";
import { clickStateModeOverride, globalUniqueDoEnabled } from "../../lib/env-tuning";
import { flowUsesUniquenessFilter, visitorShardName } from "../../lib/click-flow-select";
import { globalShardName } from "../../lib/uniqueness";
import {
  evaluateUniquenessCookie,
  readUniquenessCookie,
  type UniquenessCookieState,
} from "../../lib/uniqueness-cookie";
import { preCheckNonIpBlockRule } from "./uniqueness-cookies";
import { isLikelyBot } from "../../lib/dimensions";
import { isConfiguredBot } from "../../lib/runtime-settings";
import { collectClickSpan, timedClickPhase as timed } from "../../lib/click-telemetry";
import type {
  ClickDimensions,
  ClickRuntimeState,
  ClickUniquenessState,
  GlobalUniqueShardStub,
  RuntimeSettings,
  UniqueBatchResult,
  UniqueStub,
} from "./types";

/** Pre-flight uniqueness state prepared concurrently with IP reputation lookup. */
export interface ParallelUniquenessPreflight {
  entryBlacklist: NonNullable<CampaignConfig["blacklist"]>;
  entryWhitelist: NonNullable<CampaignConfig["whitelist"]>;
  entryHasV2: boolean;
  entryBindVisitors: "sl" | "slo" | undefined;
  entryTtlMs: number | undefined;
  entryActiveFlowIds: string[];
  entryStateTier: { tier: "edge" | "tracked" | "exact" };
  canSkipUniquenessDo: boolean;
  preEvaluatedCookieState: UniquenessCookieState | null;
  preShortCircuitedByCookie: boolean;
  preCookiePerFlow: Record<string, boolean>;
  parallelUniqueStub: UniqueStub | null;
  parallelUniqueTask: Promise<{
    batch?: UniqueBatchResult;
    single?: { isUnique: boolean; dupe: string };
  } | null> | null;
}

function startParallelUniqueStubTask(
  state: ClickRuntimeState,
  entryPayload: Ct3TokenPayload,
  ip: string,
  ua: string,
  entryColo: unknown,
  entryTtlMs: number | undefined,
  entryBindVisitors: "sl" | "slo" | undefined,
  entryActiveFlowIds: string[],
): {
  stub: UniqueStub;
  task: Promise<{ batch?: UniqueBatchResult; single?: { isUnique: boolean; dupe: string } } | null>;
} {
  const { env, c, timingOn } = state;
  const visitorShard = visitorShardName(entryPayload.campaignId, String(entryColo ?? ""), env.UNIQUE_SCOPE);
  const stub = env.UNIQUE_DO.get(env.UNIQUE_DO.idFromName(visitorShard)) as unknown as UniqueStub;
  const opts = {
    ttlMs: entryTtlMs,
    bindVisitors: entryBindVisitors,
    landingId: entryBindVisitors ? entryPayload.landingId : undefined,
    offerId: entryBindVisitors === "slo" ? entryPayload.offerId : undefined,
  };
  const task = (
    typeof stub.isUniqueBatch === "function"
      ? timed(timingOn, c, "unique-batch", () =>
          stub.isUniqueBatch!(ip, ua, { ...opts, flows: entryActiveFlowIds }),
        ).then((batch) => ({ batch }))
      : timed(timingOn, c, "unique-single", () => stub.isUnique(ip, ua, opts)).then((single) => ({ single }))
  ).catch((error: unknown) => {
    throw error;
  });
  return { stub, task };
}

async function tryPreEvaluateCookie(
  state: ClickRuntimeState,
  entryPayload: Ct3TokenPayload,
  entryActiveFlowIds: string[],
  eligible: boolean,
): Promise<{ state: UniquenessCookieState | null; hitAll: boolean; perFlow: Record<string, boolean> }> {
  const { env, header } = state;
  if (!eligible || !env.CLICK_TOKEN_SECRET) return { state: null, hitAll: false, perFlow: {} };
  const parsedCookie = await readUniquenessCookie(
    header("cookie"),
    env.CLICK_TOKEN_SECRET,
    env.CLICK_TOKEN_SECRET_PREVIOUS,
  );
  if (!parsedCookie.valid) return { state: null, hitAll: false, perFlow: {} };
  const evalCookie = evaluateUniquenessCookie(
    parsedCookie.state,
    entryPayload.campaignId,
    entryActiveFlowIds,
    entryPayload.offerId && entryPayload.offerId !== "" ? entryPayload.offerId : undefined,
  );
  return { state: parsedCookie.state, hitAll: evalCookie.hitAll, perFlow: evalCookie.hitAll ? evalCookie.perFlow : {} };
}

function computeCanSkipDo(
  state: ClickRuntimeState,
  entryHasV2: boolean,
  entryUsesVisitorBinding: boolean,
  tier: string,
  activeFlows: FlowConfig[],
  runtime: RuntimeSettings,
  ip: string,
  ua: string,
): boolean {
  if (state.options.onDecision || entryHasV2) return false;
  if ((isLikelyBot(ua) || isConfiguredBot(ua, ip, runtime)) && !entryUsesVisitorBinding) return true;
  const entryUsesUniqueness = activeFlows.some((flow) => flowUsesUniquenessFilter(flow));
  const entryHasTransfer = activeFlows.some((flow) => flow.actionType === "send_to_campaign");
  return tier !== "exact" && !entryUsesUniqueness && !entryUsesVisitorBinding && !entryHasTransfer;
}

function computeUniquenessFlags(
  state: ClickRuntimeState,
  entryCampaignCfg: CampaignConfig | null,
  entryFlows: FlowConfig[],
  runtime: RuntimeSettings,
  ip: string,
  ua: string,
  privacyCollectionAllowed: boolean,
  entryUsesIpClassList: boolean,
  preBlock: boolean,
) {
  const { env, c, options } = state;
  const entryHasV2 = entryFlows.some((flow) => flow.flowDeliveryVersion === 2);
  const bindVal = entryCampaignCfg?.bindVisitors;
  const entryBindVisitors: "sl" | "slo" | undefined = bindVal === "sl" || bindVal === "slo" ? bindVal : undefined;
  const entryUsesVisitorBinding = bindVal === "s" || Boolean(entryBindVisitors);
  const entryTtlMs =
    entryCampaignCfg?.cookiesTtl && entryCampaignCfg.cookiesTtl > 0 ? entryCampaignCfg.cookiesTtl * 1000 : undefined;
  const activeFlows = entryFlows.filter((flow) => flow.state === "active");
  const entryActiveFlowIds = activeFlows.map((flow) => flow.flowId);
  const entryStateTier = classifyCampaignClickTier(entryCampaignCfg, entryFlows, {
    allowCollectingData: privacyCollectionAllowed,
    envOverride: clickStateModeOverride(env),
  });
  collectClickSpan(c, `state-tier:${entryStateTier.tier}`, 0);
  const canSkipUniquenessDo = computeCanSkipDo(
    state,
    entryHasV2,
    entryUsesVisitorBinding,
    entryStateTier.tier,
    activeFlows,
    runtime,
    ip,
    ua,
  );
  const canCheckParallel =
    !options.dryRun &&
    !entryHasV2 &&
    privacyCollectionAllowed &&
    !preBlock &&
    !entryUsesIpClassList &&
    (entryCampaignCfg?.listMode ?? "blacklist") !== "whitelist";
  return {
    entryHasV2,
    entryBindVisitors,
    entryTtlMs,
    entryActiveFlowIds,
    entryStateTier,
    canSkipUniquenessDo,
    canCheckParallel,
  };
}

/**
 * Evaluates cookie-first uniqueness and kicks off `UNIQUE_DO` in parallel with `ipdbTask` when eligible.
 *
 * @param state Per-request runtime state.
 * @param entryPayload Verified inbound token payload.
 * @param entryCampaignCfg Entry campaign configuration.
 * @param entryFlows Entry campaign flows.
 * @param runtime Loaded runtime settings.
 * @param dims Extracted click dimensions.
 * @param ip Client IP address.
 * @param ua User-Agent string.
 * @param privacyCollectionAllowed Whether privacy settings permit data collection.
 * @returns Preflight uniqueness handle.
 */
export async function prepareParallelUniqueness(
  state: ClickRuntimeState,
  entryPayload: Ct3TokenPayload,
  entryCampaignCfg: CampaignConfig | null,
  entryFlows: FlowConfig[],
  runtime: RuntimeSettings,
  dims: ClickDimensions,
  ip: string,
  ua: string,
  privacyCollectionAllowed: boolean,
): Promise<ParallelUniquenessPreflight> {
  const { env, input } = state;
  const entryBlacklist = Array.isArray(entryCampaignCfg?.blacklist) ? entryCampaignCfg.blacklist : [];
  const entryWhitelist = Array.isArray(entryCampaignCfg?.whitelist) ? entryCampaignCfg.whitelist : [];
  const entryUsesIpClassList = [...entryBlacklist, ...entryWhitelist].some((r) => r?.type === "ip_class");
  const preBlock = preCheckNonIpBlockRule(
    state,
    entryCampaignCfg,
    entryBlacklist,
    entryWhitelist,
    entryUsesIpClassList,
    dims,
    ip,
    ua,
  );
  const flags = computeUniquenessFlags(
    state,
    entryCampaignCfg,
    entryFlows,
    runtime,
    ip,
    ua,
    privacyCollectionAllowed,
    entryUsesIpClassList,
    Boolean(preBlock),
  );
  const cookieRes = await tryPreEvaluateCookie(
    state,
    entryPayload,
    flags.entryActiveFlowIds,
    flags.canCheckParallel && !flags.entryBindVisitors,
  );

  let parallelUniqueStub: UniqueStub | null = null;
  let parallelUniqueTask: ParallelUniquenessPreflight["parallelUniqueTask"] = null;
  if (flags.canCheckParallel && !cookieRes.hitAll && !flags.canSkipUniquenessDo && env.UNIQUE_DO) {
    const started = startParallelUniqueStubTask(
      state,
      entryPayload,
      ip,
      ua,
      (input.cf as Record<string, unknown> | undefined)?.colo,
      flags.entryTtlMs,
      flags.entryBindVisitors,
      flags.entryActiveFlowIds,
    );
    parallelUniqueStub = started.stub;
    parallelUniqueTask = started.task;
  }
  return {
    entryBlacklist,
    entryWhitelist,
    ...flags,
    preEvaluatedCookieState: cookieRes.state,
    preShortCircuitedByCookie: cookieRes.hitAll,
    preCookiePerFlow: cookieRes.perFlow,
    parallelUniqueStub,
    parallelUniqueTask,
  };
}

async function resolveDoUniqueness(
  state: ClickRuntimeState,
  preflight: ParallelUniquenessPreflight,
  stub: UniqueStub | null,
  entryPayload: Ct3TokenPayload,
  ip: string,
  ua: string,
  ttlMs: number | undefined,
  bindVisitors: "sl" | "slo" | undefined,
): Promise<{ unique: boolean; streamPerFlow: Record<string, boolean> }> {
  const { c, timingOn } = state;
  if (preflight.parallelUniqueTask) {
    state.mark("pre-uniqueness");
    const resolved = await preflight.parallelUniqueTask;
    if (resolved?.batch) return { unique: resolved.batch.isUnique, streamPerFlow: resolved.batch.perFlow };
    if (resolved?.single) return { unique: resolved.single.isUnique, streamPerFlow: {} };
    return { unique: true, streamPerFlow: {} };
  }
  if (stub && typeof stub.isUniqueBatch === "function") {
    state.mark("pre-uniqueness");
    const batch = await timed(timingOn, c, "unique-batch", () =>
      stub.isUniqueBatch!(ip, ua, {
        ttlMs,
        bindVisitors,
        landingId: bindVisitors ? entryPayload.landingId : undefined,
        offerId: bindVisitors === "slo" ? entryPayload.offerId : undefined,
        flows: preflight.entryActiveFlowIds,
      }),
    );
    return { unique: batch.isUnique, streamPerFlow: batch.perFlow };
  }
  if (stub) {
    const res = await timed(timingOn, c, "unique-single", () =>
      stub.isUnique(ip, ua, {
        ttlMs,
        bindVisitors,
        landingId: bindVisitors ? entryPayload.landingId : undefined,
        offerId: bindVisitors === "slo" ? entryPayload.offerId : undefined,
      }),
    );
    return { unique: res.isUnique, streamPerFlow: {} };
  }
  return { unique: true, streamPerFlow: {} };
}

async function tryShortCircuitFromCookie(
  state: ClickRuntimeState,
  preflight: ParallelUniquenessPreflight,
  entryPayload: Ct3TokenPayload,
  uState: ClickUniquenessState,
): Promise<boolean> {
  const { env, c, header } = state;
  if (preflight.preShortCircuitedByCookie) {
    uState.cookieState = preflight.preEvaluatedCookieState ?? { c: {}, o: {}, f: {} };
    uState.shortCircuitedByCookie = true;
    uState.unique = false;
    uState.streamPerFlow = preflight.preCookiePerFlow;
    uState.globalUnique = false;
    uState.globalUniqueResolved = true;
    collectClickSpan(c, "unique-src:cookie", 0);
    return true;
  }
  if (preflight.entryBindVisitors || !env.CLICK_TOKEN_SECRET || preflight.parallelUniqueTask) return false;
  const parsedCookie = preflight.preEvaluatedCookieState
    ? { valid: true as const, state: preflight.preEvaluatedCookieState }
    : await readUniquenessCookie(header("cookie"), env.CLICK_TOKEN_SECRET, env.CLICK_TOKEN_SECRET_PREVIOUS);
  if (!parsedCookie.valid) return false;
  uState.cookieState = parsedCookie.state;
  const evalCookie = evaluateUniquenessCookie(
    uState.cookieState,
    entryPayload.campaignId,
    preflight.entryActiveFlowIds,
    entryPayload.offerId && entryPayload.offerId !== "" ? entryPayload.offerId : undefined,
  );
  if (!evalCookie.hitAll) return false;
  uState.shortCircuitedByCookie = true;
  uState.unique = false;
  uState.streamPerFlow = evalCookie.perFlow;
  uState.globalUnique = false;
  uState.globalUniqueResolved = true;
  collectClickSpan(c, "unique-src:cookie", 0);
  return true;
}

function createGlobalUniqueChecker(
  env: Env,
  ip: string,
  ua: string,
  colo: unknown,
  ttlMs: number,
): () => Promise<boolean | null> {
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

/**
 * Resolves campaign, stream, and global uniqueness using cookie short-circuiting or Durable Objects.
 *
 * @param state Per-request runtime state.
 * @param preflight Preflight uniqueness state from {@link prepareParallelUniqueness}.
 * @param entryPayload Verified inbound token payload.
 * @param entryDeliveryControls Delivery side-effect authorization controls.
 * @param privacyCollectionAllowed Whether privacy settings permit data collection.
 * @param colo Cloudflare edge colo code.
 * @param ip Client IP address.
 * @param ua User-Agent string.
 * @returns Resolved uniqueness state for downstream flow selection and AE logging.
 */
export async function resolveClickUniqueness(
  state: ClickRuntimeState,
  preflight: ParallelUniquenessPreflight,
  entryPayload: Ct3TokenPayload,
  entryDeliveryControls: DeliverySideEffectControls | null,
  privacyCollectionAllowed: boolean,
  colo: unknown,
  ip: string,
  ua: string,
): Promise<ClickUniquenessState> {
  const { env, c, options, timingOn } = state;
  const controlsPrivacyAllowed =
    entryDeliveryControls?.status === "partial" || entryDeliveryControls?.privacy !== false;
  const canCollectClick = !options.dryRun && privacyCollectionAllowed && controlsPrivacyAllowed;
  const uState: ClickUniquenessState = {
    unique: true,
    streamPerFlow: {},
    globalUnique: null,
    globalUniquePromise: Promise.resolve(null),
    globalUniqueResolved: false,
    resolveGlobalUnique: async () =>
      uState.globalUniqueResolved
        ? uState.globalUnique
        : ((uState.globalUniqueResolved = true), (uState.globalUnique = await uState.globalUniquePromise)),
    uniqueStub: null,
    cookieState: { c: {}, o: {}, f: {} },
    preEvaluatedCookieState: preflight.preEvaluatedCookieState,
    shortCircuitedByCookie: false,
    ttlMs: preflight.entryTtlMs,
    canCollectClick,
  };
  if (!canCollectClick) return uState;

  const visitorShard = visitorShardName(entryPayload.campaignId, String(colo ?? ""), env.UNIQUE_SCOPE);
  const stub =
    preflight.parallelUniqueStub ??
    (preflight.canSkipUniquenessDo
      ? null
      : (env.UNIQUE_DO.get(env.UNIQUE_DO.idFromName(visitorShard)) as unknown as UniqueStub));
  uState.uniqueStub = stub;

  if (await tryShortCircuitFromCookie(state, preflight, entryPayload, uState)) return uState;
  if (preflight.canSkipUniquenessDo) {
    Object.assign(uState, { unique: true, globalUnique: null, globalUniqueResolved: true });
    collectClickSpan(c, "unique-src:cookie-only", 0);
    return uState;
  }

  const doRes = await resolveDoUniqueness(
    state,
    preflight,
    stub,
    entryPayload,
    ip,
    ua,
    preflight.entryTtlMs,
    preflight.entryBindVisitors,
  );
  uState.unique = doRes.unique;
  uState.streamPerFlow = doRes.streamPerFlow;
  if (!globalUniqueDoEnabled(env) && !state.options.onDecision) {
    Object.assign(uState, {
      globalUnique: null,
      globalUniqueResolved: true,
      globalUniquePromise: Promise.resolve(null),
    });
    return uState;
  }
  const checkGlobalUnique = createGlobalUniqueChecker(env, ip, ua, colo, preflight.entryTtlMs);
  uState.globalUniquePromise = uState.unique
    ? timed(timingOn, c, "global-unique", checkGlobalUnique)
    : Promise.resolve(false);
  return uState;
}
