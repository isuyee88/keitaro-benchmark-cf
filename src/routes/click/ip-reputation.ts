/**
 * Concurrent IP reputation, flat snapshot, mobile carrier, and visitor code resolution for the click hot path.
 *
 * @module routes/click/ip-reputation
 */

import type { CampaignConfig } from "../../lib/campaign-config";
import type { FlowConfig } from "../../lib/flow-config";
import { computeVisitorCode } from "../../lib/click-flow-select";
import { createFlagshipProvider } from "../../lib/click-kernel-canary";
import { resolveIpAsnLists } from "../../lib/flagship-ip-lists";
import { collectClickSpan, timedClickPhase as timed } from "../../lib/click-telemetry";
import { botIpdbSyncBudgetMs, clickRawContextMode } from "../../lib/env-tuning";
import { classifyClickIp, lookupMobileCarrier, prefetchIpReputation } from "../../lib/ip-reputation-lookup";
import { ipdbFlatReadEnabled, loadFlatIpSnapshot, type FlatSnapshotLoadResult } from "../../lib/ipdb-flat-cache";
import { DEFAULT_IP_REPUTATION_SETTINGS, type IpReputation } from "../../../shared/ip-reputation";
import type { ClickRuntimeState, PrefetchedIpReputation, RuntimeSettings } from "./types";

let lastKnownIpReputationEnabled: boolean | null = null;
let lastKnownBotEnforce: boolean | null = null;
const CAMPAIGN_IPDB_NEED_MEMO_MAX = 512;
const campaignNeedsIpdbMemo = new Map<string, boolean>();

function recordCampaignIpdbNeed(campaignId: string, needed: boolean): void {
  if (!campaignId) return;
  if (campaignNeedsIpdbMemo.has(campaignId)) campaignNeedsIpdbMemo.delete(campaignId);
  campaignNeedsIpdbMemo.set(campaignId, needed);
  if (campaignNeedsIpdbMemo.size > CAMPAIGN_IPDB_NEED_MEMO_MAX) {
    const oldest = campaignNeedsIpdbMemo.keys().next().value;
    if (oldest !== undefined) campaignNeedsIpdbMemo.delete(oldest);
  }
}

/** Resets warm-isolate IPDB rule-gating hints (intended for unit tests). */
export function resetClickIpReputationMemo(): void {
  lastKnownIpReputationEnabled = null;
  lastKnownBotEnforce = null;
  campaignNeedsIpdbMemo.clear();
}

/** Handle returned by {@link startT0IpPrefetch} for parallel t0 IPDB/flat loading. */
export interface T0IpPrefetchHandle {
  flatModeCandidate: boolean;
  t0IpPrefetch: PrefetchedIpReputation | null;
  t0FlatPrefetch: Promise<FlatSnapshotLoadResult["snapshot"] | null> | null;
  trackFlatLoad: (
    promise: Promise<FlatSnapshotLoadResult | null> | null,
  ) => Promise<FlatSnapshotLoadResult["snapshot"] | null> | null;
}

/**
 * Starts IP reputation prefetching at `t0` in parallel with live config loading.
 *
 * @param state Per-request runtime state.
 * @param ip Client IP address.
 * @returns Prefetch handles consumed after live config loads.
 */
export function startT0IpPrefetch(state: ClickRuntimeState, ip: string, campaignId?: string): T0IpPrefetchHandle {
  const { env, c, cacheBase, defer, workerExports } = state;
  const flatModeCandidate = Boolean(env.IP_DB_CACHE) && ipdbFlatReadEnabled(env);
  const trackFlatLoad = (
    promise: Promise<FlatSnapshotLoadResult | null> | null,
  ): Promise<FlatSnapshotLoadResult["snapshot"] | null> | null => {
    if (!promise) return null;
    const started = performance.now();
    return promise
      .then((loaded) => {
        state.ipdbFlatSource = loaded?.source ?? "miss";
        state.ipdbFlatStatus = loaded?.cacheStatus;
        state.ipdbFlatMs = Math.max(0, Math.round(performance.now() - started));
        collectClickSpan(
          c,
          `ipdb-flat:${state.ipdbFlatSource}${state.ipdbFlatStatus ? `:${state.ipdbFlatStatus}` : ""}`,
          state.ipdbFlatMs,
        );
        return loaded?.snapshot ?? null;
      })
      .catch(() => {
        state.ipdbFlatSource = "miss";
        return null;
      });
  };
  const deferUntilRules = clickRawContextMode(env) === "off";
  const allowBotFlatPrefetch =
    botIpdbSyncBudgetMs(env) > 0 && env.BOT_ENFORCEMENT !== "off" && lastKnownBotEnforce !== false;
  const knownCampaignNeedsIpdb = Boolean(campaignId && campaignNeedsIpdbMemo.get(campaignId) === true);
  const t0IpPrefetch =
    !deferUntilRules && env.IP_DB_CACHE && !flatModeCandidate && lastKnownIpReputationEnabled !== false
      ? prefetchIpReputation(env, ip, cacheBase, Date.now(), defer, state.observeIpdb)
      : null;
  const t0FlatPrefetch =
    (!deferUntilRules || allowBotFlatPrefetch || knownCampaignNeedsIpdb) &&
    flatModeCandidate &&
    lastKnownIpReputationEnabled !== false
      ? trackFlatLoad(loadFlatIpSnapshot(env, workerExports, defer))
      : null;
  return { flatModeCandidate, t0IpPrefetch, t0FlatPrefetch, trackFlatLoad };
}

/** Handle returned by {@link startIpReputationAndCarrier} for awaiting IPDB, carrier, and visitor code. */
export interface IpReputationTasks {
  ipReputationEnabled: boolean;
  needsSyncIpReputation: boolean;
  botBudgeted: boolean;
  ipdbBudgetStartedAt: number | undefined;
  didBudgetTimeout: () => boolean;
  getBudgetWaitedAt: () => number | undefined;
  entryUsesOperatorFilter: boolean;
  ipdbTask: Promise<IpReputation | null>;
  mobileCarrierTask: Promise<string | null>;
  visitorCodeTask: Promise<string>;
  carrierSettledAtRef: () => number | undefined;
}

function buildIpdbWaitTask(
  state: ClickRuntimeState,
  rawIpdbTask: Promise<IpReputation | null>,
  enabled: boolean,
  botBudgeted: boolean,
  botBudgetMs: number,
  needsSync: boolean,
): {
  ipdbTask: Promise<IpReputation | null>;
  didBudgetTimeout: () => boolean;
  getBudgetWaitedAt: () => number | undefined;
} {
  let timedOut = false;
  let waitedAt: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (!enabled) {
    return { ipdbTask: Promise.resolve(null), didBudgetTimeout: () => false, getBudgetWaitedAt: () => undefined };
  }
  if (!botBudgeted) {
    const task = needsSync ? rawIpdbTask : Promise.resolve(state.settledIpReputation);
    return { ipdbTask: task, didBudgetTimeout: () => false, getBudgetWaitedAt: () => undefined };
  }
  const ipdbTask = Promise.race([
    rawIpdbTask.then((rep) => rep ?? null),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        waitedAt = performance.now();
        resolve(null);
      }, botBudgetMs);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
  return { ipdbTask, didBudgetTimeout: () => timedOut, getBudgetWaitedAt: () => waitedAt };
}

function computeIpdbWaitMode(
  enabled: boolean,
  waitsForRouting: boolean,
  waitsForBot: boolean,
  botBudgeted: boolean,
  waitsForExecution: boolean,
): ClickRuntimeState["ipdbWaitMode"] {
  if (!enabled) return "disabled";
  if (waitsForRouting && waitsForBot) return "routing_and_bot";
  if (waitsForRouting) return "routing";
  if (waitsForBot) return botBudgeted ? "bot_enforce_budget" : "bot_enforce";
  return waitsForExecution ? "execution" : "background";
}

function hasEntryIpClassConsumer(entryCampaignCfg: CampaignConfig | null, entryFlows: FlowConfig[]): boolean {
  const bl = Array.isArray(entryCampaignCfg?.blacklist) ? entryCampaignCfg.blacklist : [];
  const wl = Array.isArray(entryCampaignCfg?.whitelist) ? entryCampaignCfg.whitelist : [];
  if ([...bl, ...wl].some((r) => r?.type === "ip_class")) return true;
  return entryFlows.some(
    (flow) =>
      flow.state === "active" &&
      Boolean(flow.filters && (flow.filters.includes("ip_class") || flow.filters.includes("proxy"))),
  );
}

function startRawIpdbTask(
  state: ClickRuntimeState,
  ip: string,
  runtime: RuntimeSettings,
  t0Handle: T0IpPrefetchHandle,
  effectiveEnabled: boolean,
): { rawIpdbTask: Promise<IpReputation | null>; flatMode: boolean; ipPrefetch: PrefetchedIpReputation | null } {
  const { env, c, input, cacheBase, defer, timingOn, workerExports } = state;
  const settings = runtime.ipReputation ?? DEFAULT_IP_REPUTATION_SETTINGS;
  const flatMode = effectiveEnabled && t0Handle.flatModeCandidate;
  const flatSnapshotPromise = flatMode
    ? (t0Handle.t0FlatPrefetch ?? t0Handle.trackFlatLoad(loadFlatIpSnapshot(env, workerExports, defer)))
    : null;
  const ipPrefetch =
    effectiveEnabled && !flatMode
      ? (t0Handle.t0IpPrefetch ?? prefetchIpReputation(env, ip, cacheBase, Date.now(), defer, state.observeIpdb))
      : null;

  const rawIpdbTask: Promise<IpReputation | null> = effectiveEnabled
    ? timed(timingOn, c, "ipdb", () =>
        classifyClickIp(env, {
          ip,
          asn: (input.cf as Record<string, unknown> | undefined)?.asn as number | string | undefined,
          settings,
          bots: runtime.bots,
          cacheBase,
          prefetched: ipPrefetch,
          flat: flatSnapshotPromise,
          resolveAsnLists: async () => (await resolveIpAsnLists({ provider: createFlagshipProvider(env.FLAGS) })).lists,
          observe: state.observeIpdb,
        }),
      ).catch(() => null)
    : Promise.resolve(null);

  state.ipReputationSettled = !effectiveEnabled;
  state.pendingRawIpdbTask = rawIpdbTask;
  if (effectiveEnabled) {
    void rawIpdbTask.then((rep) => {
      state.ipdbSettledAt = performance.now();
      state.settledIpReputation = rep;
      state.ipReputationSettled = true;
    });
  }
  return { rawIpdbTask, flatMode, ipPrefetch };
}

function startMobileCarrierTask(
  state: ClickRuntimeState,
  entryFlows: FlowConfig[],
  ipReputationEnabled: boolean,
  flatMode: boolean,
  ipPrefetch: PrefetchedIpReputation | null,
): { entryUsesOperatorFilter: boolean; mobileCarrierTask: Promise<string | null> } {
  const { env, input, hasExecutionCtx } = state;
  const entryUsesOperatorFilter = entryFlows.some(
    (flow) => flow.state === "active" && Boolean(flow.filters && flow.filters.includes("operator")),
  );
  const wantsCarrier = entryUsesOperatorFilter || (!flatMode && ipReputationEnabled);
  const rawMobileCarrierTask: Promise<string | null> = wantsCarrier
    ? lookupMobileCarrier(
        env,
        (input.cf as Record<string, unknown> | undefined)?.asn as number | string | undefined,
        ipPrefetch,
        state.observeIpdb,
      ).catch(() => null)
    : Promise.resolve(null);
  state.pendingRawMobileCarrierTask = rawMobileCarrierTask;
  if (wantsCarrier) {
    void rawMobileCarrierTask.then((carrier) => {
      state.carrierSettledAt = performance.now();
      state.settledMobileCarrier = carrier;
    });
  }
  const mobileCarrierTask =
    entryUsesOperatorFilter || !hasExecutionCtx ? rawMobileCarrierTask : Promise.resolve(state.settledMobileCarrier);
  return { entryUsesOperatorFilter, mobileCarrierTask };
}

/**
 * Configures synchronous vs. background IP reputation, mobile carrier, and visitor code tasks.
 *
 * @param state Per-request runtime state.
 * @param ip Client IP address.
 * @param ua User-Agent string.
 * @param runtime Loaded runtime settings.
 * @param entryCampaignCfg Entry campaign configuration.
 * @param entryFlows Entry campaign flows.
 * @param t0Handle Prefetch handle created at `t0`.
 * @returns Tasks and flags for downstream awaiting and telemetry.
 */
function resolveIpReputationFlags(
  state: ClickRuntimeState,
  runtime: RuntimeSettings,
  entryCampaignCfg: CampaignConfig | null,
  entryFlows: FlowConfig[],
) {
  const { env, options, hasExecutionCtx } = state;
  const settings = runtime.ipReputation ?? DEFAULT_IP_REPUTATION_SETTINGS;
  lastKnownIpReputationEnabled = settings.enabled;
  const waitsForRouting = !settings.observeOnly && hasEntryIpClassConsumer(entryCampaignCfg, entryFlows);
  const waitsForBot = runtime.bots.evidenceMode === "enforce" && env.BOT_ENFORCEMENT !== "off";
  lastKnownBotEnforce = waitsForBot;
  if (entryCampaignCfg?.campaignId) recordCampaignIpdbNeed(entryCampaignCfg.campaignId, waitsForRouting);
  const waitsForExecution = !hasExecutionCtx || Boolean(options.dryRun || options.onReputation);
  const needsBackgroundEnrichment = clickRawContextMode(env) !== "off";
  const effectiveEnabled =
    settings.enabled && (waitsForRouting || waitsForBot || waitsForExecution || needsBackgroundEnrichment);
  return { waitsForRouting, waitsForBot, waitsForExecution, effectiveEnabled };
}

export function startIpReputationAndCarrier(
  state: ClickRuntimeState,
  ip: string,
  ua: string,
  runtime: RuntimeSettings,
  entryCampaignCfg: CampaignConfig | null,
  entryFlows: FlowConfig[],
  t0Handle: T0IpPrefetchHandle,
): IpReputationTasks {
  const { env } = state;
  const { waitsForRouting, waitsForBot, waitsForExecution, effectiveEnabled } = resolveIpReputationFlags(
    state,
    runtime,
    entryCampaignCfg,
    entryFlows,
  );
  state.ipReputationEnabledForClick = effectiveEnabled;

  const { rawIpdbTask, flatMode, ipPrefetch } = startRawIpdbTask(state, ip, runtime, t0Handle, effectiveEnabled);
  const botBudgetMs = botIpdbSyncBudgetMs(env);
  const botBudgeted = waitsForBot && botBudgetMs > 0 && !waitsForRouting && !waitsForExecution;
  const needsSyncIpReputation = waitsForExecution || waitsForRouting || (waitsForBot && !botBudgeted);

  state.ipdbWaitMode = computeIpdbWaitMode(
    effectiveEnabled,
    waitsForRouting,
    waitsForBot,
    botBudgeted,
    waitsForExecution,
  );
  state.needsSyncIpReputationForClick = needsSyncIpReputation;

  const ipdbBudgetStartedAt = botBudgeted && effectiveEnabled ? performance.now() : undefined;
  const waitBundle = buildIpdbWaitTask(
    state,
    rawIpdbTask,
    effectiveEnabled,
    botBudgeted,
    botBudgetMs,
    needsSyncIpReputation,
  );
  const { entryUsesOperatorFilter, mobileCarrierTask } = startMobileCarrierTask(
    state,
    entryFlows,
    effectiveEnabled,
    flatMode,
    ipPrefetch,
  );

  return {
    ipReputationEnabled: effectiveEnabled,
    needsSyncIpReputation,
    botBudgeted,
    ipdbBudgetStartedAt,
    didBudgetTimeout: waitBundle.didBudgetTimeout,
    getBudgetWaitedAt: waitBundle.getBudgetWaitedAt,
    entryUsesOperatorFilter,
    ipdbTask: waitBundle.ipdbTask,
    mobileCarrierTask,
    visitorCodeTask: computeVisitorCode(ip, ua),
    carrierSettledAtRef: () => state.carrierSettledAt,
  };
}

/**
 * Awaits mobile carrier and visitor code tasks after uniqueness is settled (avoiding unhandled rejection windows).
 *
 * @param state Per-request runtime state.
 * @param tasks IP reputation and carrier task handles.
 * @returns Resolved mobile carrier and visitor code strings.
 */
export async function awaitCarrierAndVisitorCode(
  state: ClickRuntimeState,
  tasks: IpReputationTasks,
): Promise<{ mobileCarrier: string | null; visitorCode: string }> {
  const carrierWaitStart =
    tasks.carrierSettledAtRef() === undefined &&
    (tasks.entryUsesOperatorFilter || (!state.hasExecutionCtx && tasks.ipReputationEnabled))
      ? performance.now()
      : undefined;
  const [mobileCarrier, visitorCode] = await Promise.all([tasks.mobileCarrierTask, tasks.visitorCodeTask]);
  if (carrierWaitStart !== undefined && state.carrierSettledAt !== undefined) {
    state.carrierWaitMs = Math.max(0, Math.round(state.carrierSettledAt - carrierWaitStart));
  }
  return { mobileCarrier, visitorCode };
}
