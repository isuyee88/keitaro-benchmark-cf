/**
 * Per-request telemetry, Analytics Engine (AE) persistence, and async system logging for the click hot path.
 *
 * @module routes/click/telemetry
 */

import type { Context } from "hono";
import type { Env } from "../../types";
import type { ClickAnalyticsRow } from "../../lib/ae";
import { createClickEventSink, createClickFactEventV1 } from "../../lib/click-event-sink";
import { collectClickMark, d7ZeroSignal } from "../../lib/click-telemetry";
import { batchInsertAdminLogs } from "../../lib/admin-logs";
import { enrichClickRowWithIpReputation } from "../../lib/click-route-helpers";
import { ipReputationContext } from "../../lib/ip-reputation";
import { isLikelyBot } from "../../lib/dimensions";
import { isConfiguredBot } from "../../lib/runtime-settings";
import type { IpReputation } from "../../../shared/ip-reputation";
import type { FlatSnapshotExports } from "../../lib/ipdb-flat-cache";
import type { DeferTask } from "../../lib/outbound-subid";
import type { ObserveConfigCache } from "../../lib/live-config-cache";
import type { ObserveIpdbRead } from "../../lib/ip-reputation-lookup";
import type { ClickRequestContext } from "../../lib/click-request-context";
import type {
  ClickDimensions,
  ClickExecutionOptions,
  ClickExecutionRequest,
  ClickRuntimeState,
  ClickSystemLogEntry,
  ConfigCacheReads,
  RuntimeSettings,
} from "./types";

let hasProcessedLiveClick = false;

function resolveExecutionCtxFlags(c: Context<{ Bindings: Env }>): {
  hasExecutionCtx: boolean;
  workerExports: FlatSnapshotExports | undefined;
} {
  let hasExecutionCtx = false;
  try {
    hasExecutionCtx = Boolean(c.executionCtx && typeof c.executionCtx.waitUntil === "function");
  } catch {}
  let workerExports: FlatSnapshotExports | undefined;
  try {
    workerExports = (c.executionCtx as unknown as { exports?: FlatSnapshotExports } | undefined)?.exports ?? undefined;
  } catch {
    workerExports = undefined;
  }
  return { hasExecutionCtx, workerExports };
}

function createConfigObserver(reads: ConfigCacheReads): ObserveConfigCache {
  return (part, state, token, ms) => {
    reads[part] = {
      state,
      ...(token === null || (token && /^[\w-]{1,64}$/.test(token)) ? { token } : {}),
      ...(ms === undefined ? {} : { ms: Math.max(0, Math.round(ms)) }),
    };
  };
}

function resolveRuntimeInput(c: Context<{ Bindings: Env }>, options: ClickExecutionOptions): ClickExecutionRequest {
  return (
    options.input ?? {
      url: new URL(c.req.url),
      headers: c.req.raw.headers,
      cf: (c.req.raw as Request & { cf?: Record<string, unknown> }).cf,
    }
  );
}

function createClickMarker(c: Context<{ Bindings: Env }>, t0: number, timingOn: boolean) {
  return (label: string) => {
    const t = Math.round(performance.now() - t0);
    collectClickMark(c, label, t);
    if (timingOn) console.log({ event: "click-phase", label, t });
  };
}

/**
 * Initializes the mutable per-request state, timing helpers, and cache observers for a click.
 *
 * @param c Hono request context.
 * @param options Click execution options.
 * @returns Initialized runtime state bag for the click.
 */
export function createClickRuntimeState(
  c: Context<{ Bindings: Env }>,
  options: ClickExecutionOptions,
): ClickRuntimeState {
  const env = c.env;
  const input = resolveRuntimeInput(c, options);
  const { hasExecutionCtx, workerExports } = resolveExecutionCtxFlags(c);
  const defer: DeferTask = (task) => {
    try {
      c.executionCtx.waitUntil(task);
    } catch {
      /* app.request tests have no execution context; the task keeps running on its own. */
    }
  };
  const t0 = performance.now();
  const isolateFirstClick = !hasProcessedLiveClick;
  if (!options.dryRun) hasProcessedLiveClick = true;
  const timingOn = c.env.CLICK_TIMING_LOG === "true";
  const ipdbReads: ClickRuntimeState["ipdbReads"] = {};
  let ipdbGeneration: string | undefined;

  const observeConfig = (reads: ConfigCacheReads): ObserveConfigCache | undefined =>
    options.dryRun ? undefined : createConfigObserver(reads);
  const observeIpdb = createIpdbObserver(options.dryRun, ipdbReads, (g) => {
    ipdbGeneration = g;
  });

  return {
    c,
    env,
    input,
    options,
    header: (name: string) => input.headers.get(name) ?? "",
    hasExecutionCtx,
    workerExports,
    defer,
    t0,
    isolateFirstClick,
    elapsedMs: () => Math.max(0, Math.round(performance.now() - t0)),
    cacheBase: new URL(c.req.url).origin,
    timingOn,
    mark: createClickMarker(c, t0, timingOn),
    configLoadedMs: 0,
    ipdbWaitMs: 0,
    ipdbSettledAt: undefined,
    ipdbFlatSource: undefined,
    ipdbFlatMs: 0,
    ipdbFlatStatus: undefined,
    carrierWaitMs: 0,
    carrierSettledAt: undefined,
    ipdbWaitMode: "disabled",
    cfgSrc: "d1",
    transferConfigSources: [],
    configReads: {},
    capacityReads: {},
    landingReads: {},
    transferReads: [],
    observeConfig,
    offerCapacitySource: undefined,
    landingSource: undefined,
    get ipdbGeneration() {
      return ipdbGeneration;
    },
    set ipdbGeneration(val: string | undefined) {
      ipdbGeneration = val;
    },
    ipdbReads,
    observeIpdb,
    ipReputationEnabledForClick: false,
    needsSyncIpReputationForClick: false,
    ipReputationSettled: true,
    settledIpReputation: null,
    settledMobileCarrier: null,
    pendingRawIpdbTask: Promise.resolve(null),
    pendingRawMobileCarrierTask: Promise.resolve(null),
    botSourceBaseForAsync: null,
    runtimeBotsForAsync: null,
    liveConfigsByCampaign: new Map(),
    routingStorageUnavailable: false,
    sideEffectControlsMemo: new Map(),
  };
}

function createIpdbObserver(
  dryRun: boolean | undefined,
  ipdbReads: ClickRuntimeState["ipdbReads"],
  onGeneration: (gen: string) => void,
): ObserveIpdbRead | undefined {
  if (dryRun) return undefined;
  return (part, source, outcome, ms, generation) => {
    if (generation && /^[\w-]{1,64}$/.test(generation)) onGeneration(generation);
    ipdbReads[part] = {
      ...ipdbReads[part],
      [source]: { outcome, ...(ms === undefined ? {} : { ms: Math.max(0, Math.round(ms)) }) },
    };
  };
}

function buildPerformanceAndCacheMeta(state: ClickRuntimeState, routeReadyMs: number | undefined) {
  return {
    performance: {
      config_loaded_ms: state.configLoadedMs,
      ipdb_wait_ms: state.ipdbWaitMs,
      ipdb_wait_mode: state.ipdbWaitMode,
      ...(state.ipdbFlatSource ? { ipdb_flat_src: state.ipdbFlatSource, ipdb_flat_ms: state.ipdbFlatMs } : {}),
      ...(state.ipdbFlatStatus ? { ipdb_flat_status: state.ipdbFlatStatus } : {}),
      carrier_wait_ms: state.carrierWaitMs,
      route_ready_ms: routeReadyMs,
      isolate_first_click: state.isolateFirstClick,
    },
    cache: {
      config: state.env.DB ? state.cfgSrc : "legacy",
      ...(state.transferConfigSources.length ? { transfer_config: [...state.transferConfigSources] } : {}),
      config_reads: state.configReads,
      ...(state.transferReads.length ? { transfer_config_reads: [...state.transferReads] } : {}),
      offer_capacity: state.offerCapacitySource,
      ...(Object.keys(state.capacityReads).length ? { offer_capacity_reads: state.capacityReads } : {}),
      landing: state.landingSource,
      ...(Object.keys(state.landingReads).length ? { landing_reads: state.landingReads } : {}),
      ipdb: state.ipdbReads,
      ipdb_generation: state.ipdbGeneration,
    },
  };
}

function emitD7ZeroCacheSignal(state: ClickRuntimeState, row: ClickAnalyticsRow): void {
  const d7Signal = d7ZeroSignal(row, {
    hasExecutionCtx: state.hasExecutionCtx,
    ipReputationSettled: state.ipReputationSettled,
  });
  if (!d7Signal) return;
  console.warn(d7Signal);
  try {
    state.env.CACHE_AE?.writeDataPoint?.({
      indexes: ["__d7zero"],
      doubles: [
        d7Signal.bridgeTimeMs === undefined ? 1 : 0,
        d7Signal.cfgSrc === "memo" ? 1 : 0,
        d7Signal.capSrc === "memo" ? 1 : 0,
        Number(d7Signal.httpStatus) || 0,
      ],
      blobs: [String(d7Signal.clickId ?? ""), String(d7Signal.campaignId ?? "")],
    });
  } catch {
    /* AE 写失败不阻断点击 */
  }
}

function deferIpdbEnrichment(
  state: ClickRuntimeState,
  row: ClickAnalyticsRow,
  persist: (value: ClickAnalyticsRow) => void,
): boolean {
  const botBase = state.botSourceBaseForAsync;
  const botsCfg = state.runtimeBotsForAsync;
  const shouldDefer =
    state.hasExecutionCtx &&
    state.ipReputationEnabledForClick &&
    !state.needsSyncIpReputationForClick &&
    !state.ipReputationSettled &&
    Boolean(botBase) &&
    Boolean(botsCfg);
  if (!shouldDefer || !botBase || !botsCfg) return false;
  state.defer(
    Promise.race([
      Promise.all([state.pendingRawIpdbTask, state.pendingRawMobileCarrierTask]),
      new Promise<[null, null]>((resolve) => setTimeout(() => resolve([null, null]), 3_000)),
    ])
      .then(([rep, carrier]) => persist(enrichClickRowWithIpReputation(row, rep, carrier, botBase, botsCfg)))
      .catch(() => persist(row)),
  );
  return true;
}

function applySyncIpdbEnrichment(state: ClickRuntimeState, row: ClickAnalyticsRow): ClickAnalyticsRow {
  const botBase = state.botSourceBaseForAsync;
  const botsCfg = state.runtimeBotsForAsync;
  const canSync =
    (state.settledIpReputation || state.settledMobileCarrier) && botBase && botsCfg && !row.requestContext?.ip_class;
  return canSync
    ? enrichClickRowWithIpReputation(row, state.settledIpReputation, state.settledMobileCarrier, botBase, botsCfg)
    : row;
}

/**
 * Writes a click telemetry data point to Analytics Engine, deferring IP reputation enrichment
 * via `waitUntil` when the lookup is still in flight on non-blocking routes.
 *
 * @param state Per-request runtime state.
 * @param payload Click analytics row with optional `routeReadyMs`.
 */
export function writeClickAnalytics(
  state: ClickRuntimeState,
  { routeReadyMs, ...row }: ClickAnalyticsRow & { routeReadyMs?: number },
): void {
  if (state.options.dryRun) return;
  const { performance: perfMeta, cache } = buildPerformanceAndCacheMeta(state, routeReadyMs);
  const sink = createClickEventSink(state.env);
  const persist = (value: ClickAnalyticsRow) =>
    sink.emit(createClickFactEventV1({ ...value, performance: { ...perfMeta, cache } }));
  emitD7ZeroCacheSignal(state, row);

  if (deferIpdbEnrichment(state, row, persist)) return;
  persist(applySyncIpdbEnrichment(state, row));
}

/**
 * Records a non-blocking system log entry in `admin_logs` via `waitUntil` for 404 or blocked clicks.
 *
 * @param state Per-request runtime state.
 * @param requestUrl Parsed request URL.
 * @param ip Client IP address.
 * @param ua User-Agent string.
 * @param dims Extracted click dimensions.
 * @param entry Structured log payload.
 */
export function recordClickSystemLog(
  state: ClickRuntimeState,
  requestUrl: URL,
  ip: string,
  ua: string,
  dims: ClickDimensions,
  entry: ClickSystemLogEntry,
): void {
  if (state.options.dryRun || !state.env.DB || typeof (state.env.DB as { prepare?: unknown }).prepare !== "function") {
    return;
  }
  const reqUrl = `${requestUrl.pathname}${requestUrl.search}`.slice(0, 512);
  state.defer(
    batchInsertAdminLogs(state.env.DB, [
      {
        category: entry.category,
        entityType: entry.campaignId ? "campaign_id" : undefined,
        entityId: entry.campaignId || undefined,
        action: entry.action,
        method: "GET",
        url: (entry.url ?? reqUrl).slice(0, 512),
        status: entry.status,
        error: entry.error.slice(0, 512),
        metadata: JSON.stringify({
          ip,
          country: dims.country || undefined,
          ua: ua.slice(0, 200),
          ...(entry.flowId ? { flowId: entry.flowId } : {}),
          ...(entry.offerId ? { offerId: entry.offerId } : {}),
          ...(entry.landingId ? { landingId: entry.landingId } : {}),
        }),
      },
    ]).catch(() => {}),
  );
}

/**
 * Records a list-blocked click to Analytics Engine under the `<campaignId>:blocked` index.
 *
 * @param state Per-request runtime state.
 * @param dims Extracted click dimensions.
 * @param ua User-Agent string.
 * @param ip Client IP address.
 * @param runtime Runtime settings snapshot.
 * @param ipReputation Resolved IP reputation if available.
 * @param blockedRequestContext Privacy-filtered request context.
 * @param clickId Generated click ID.
 * @param campaignId Campaign ID being evaluated.
 * @param reason Block reason string.
 */
export function recordBlockedClick(
  state: ClickRuntimeState,
  dims: ClickDimensions,
  ua: string,
  ip: string,
  runtime: RuntimeSettings,
  ipReputation: IpReputation | null,
  blockedRequestContext: ClickRequestContext,
  clickId: string,
  campaignId: string,
  reason: string,
): void {
  if (state.options.dryRun || !state.env.CLICK_AE) return;
  try {
    writeClickAnalytics(state, {
      routeReadyMs: state.elapsedMs(),
      campaignId: `${campaignId}:blocked`,
      clickId,
      offerId: "",
      flowId: "",
      landingId: "",
      sourceId: "",
      subId: "",
      country: dims.country,
      device: dims.device,
      os: dims.os,
      browser: dims.browser,
      isBot: isLikelyBot(ua) || isConfiguredBot(ua, ip, runtime) ? "1" : "0",
      referrer: dims.referrer,
      ts: new Date().toISOString(),
      isUnique: 0,
      ipScore: ipReputation?.score ?? 0,
      blocked: 1,
      cost: 0,
      revenue: 0,
      requestContext: {
        ...blockedRequestContext,
        ...(ipReputation ? ipReputationContext(ipReputation) : {}),
        blocked: true,
        blocked_reason: reason,
      },
      context: { blocked: true, blocked_reason: reason },
    });
  } catch {
    /* 统计写入失败不得改变拦截响应。 */
  }
}
