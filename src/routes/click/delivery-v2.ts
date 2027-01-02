/**
 * Version 2 / independent flow delivery.
 *
 * @module routes/click/delivery-v2
 */

import type { Ct3TokenPayload } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import type { FlowConfig } from "../../lib/flow-config";
import { loadFlowRuntimeVersion } from "../../lib/runtime-versions";
import { loadFlowDeliveryVersion } from "../../lib/runtime-delivery-versions";
import { loadFlowDeliveryVersionCached, loadFlowRuntimeVersionCached } from "../../lib/runtime-version-cache";
import { hotPathReadMode, hotPathSession } from "../../lib/hot-path-session";
import {
  prepareIndependentEntry,
  type IndependentBundleParts,
  type IndependentDimensions,
  type IndependentRuntimeResult,
} from "../../lib/independent-runtime";
import { publishLandingEntryBundle } from "../../lib/landing-entry-bundle";
import { prepareDeliveryEntry, type DeliveryRuntimeResult } from "../../lib/landing-delivery-runtime";
import { readTrustedCapture } from "../../lib/progression-capture";
import { independentVisitorBinding } from "../../lib/independent-visitor-binding";
import { visitorShardName } from "../../lib/click-flow-select";
import { visitorCookie, type VisitorBundleStub } from "../../lib/visitor-binding";
import { decimalClickCost } from "../../lib/runtime-outbound";
import { INBOUND_PARAMETER_KEYS } from "../../../shared/flow-filters";
import { clickPhaseSegments, timedClickPhase as timed } from "../../lib/click-telemetry";
import { injectLandingTelemetryResponse } from "../../lib/landing-telemetry-hook";
import { captureClickObservation, captureFailedDeliveryParents, loadCurrentParentCampaignIds } from "./context-capture";
import type { ClickDecisionContext, ClickDecisionInfo, FlowSelectionResult, RuntimeSettings } from "./types";

const IMMUTABLE_FLOW_TTL_SEC = 30 * 86_400;

/** Callback signature used to emit final click decisions to `onDecision` and shadow kernel. */
export type ReportDecisionFn = (
  value: Omit<
    ClickDecisionInfo,
    "clickId" | "unique" | "streamUnique" | "globalUnique" | "isBot" | "cookiesTtlSeconds"
  >,
) => void;

/** Helper signature returning the stream uniqueness bit (`1` or `0`) for AE rows. */
export type StreamUniqueBitFn = (campaignId: string, flowId: string | null | undefined) => number;

type LoadedFlowVersion = NonNullable<
  Awaited<ReturnType<typeof loadFlowRuntimeVersion | typeof loadFlowDeliveryVersion>>
>;

type PreparedV2Entry =
  { kind: "v2"; result: DeliveryRuntimeResult } | { kind: "legacy"; result: IndependentRuntimeResult };

async function loadV2OrLegacyVersion(
  ctx: ClickDecisionContext,
  selectedFlow: FlowConfig,
): Promise<LoadedFlowVersion | null> {
  const { env, c, timingOn, defer, cacheBase, options } = ctx.state;
  const { flowId, flowVersionId, flowDeliveryVersion } = selectedFlow;
  const bundled = flowVersionId ? options.preloadedBundle?.flowVersions[flowVersionId] : undefined;
  if (bundled && bundled.flowId === flowId) return bundled;
  return timed<LoadedFlowVersion | null>(timingOn, c, "flow-version", () =>
    flowDeliveryVersion === 2
      ? loadFlowDeliveryVersionCached(
          hotPathSession(env.DB, hotPathReadMode(env.CLICK_READ_MODE)),
          env.DOMAIN_CONFIG_CACHE,
          flowId,
          flowVersionId!,
          IMMUTABLE_FLOW_TTL_SEC,
          defer,
          cacheBase,
          env,
        )
      : loadFlowRuntimeVersionCached(
          env.DB,
          env.DOMAIN_CONFIG_CACHE,
          flowId,
          flowVersionId!,
          IMMUTABLE_FLOW_TTL_SEC,
          defer,
          cacheBase,
          env,
        ),
  );
}

async function resolveV2TargetBinding(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig | null,
  selectedFlow: FlowConfig,
  runtime: RuntimeSettings,
) {
  const { state, privacyCollectionAllowed, uniqueness, requestContext, identity } = ctx;
  const shouldBind =
    Boolean(campaignCfg?.bindingGeneration) &&
    runtime.main.trackingCookies &&
    selectedFlow.collectClicks !== false &&
    Boolean(uniqueness.uniqueStub) &&
    (campaignCfg?.bindVisitors === "sl" || campaignCfg?.bindVisitors === "slo");
  if (!shouldBind || !campaignCfg?.bindingGeneration) return { browser: null, targetBinding: undefined };
  const browser = await identity();
  const shard = visitorShardName(payload.campaignId, String(requestContext.colo ?? ""), state.env.UNIQUE_SCOPE);
  const stub = state.env.UNIQUE_DO.get(state.env.UNIQUE_DO.idFromName(shard)) as unknown as VisitorBundleStub;
  const targetBinding = independentVisitorBinding(stub, {
    visitorKey: browser.visitorKey,
    generation: campaignCfg.bindingGeneration,
    flowId: selectedFlow.flowId,
    policy: campaignCfg.bindVisitors,
    ttlSeconds: campaignCfg.cookiesTtl,
    privacy: privacyCollectionAllowed,
    trackingCookies: runtime.main.trackingCookies,
  });
  return { browser, targetBinding };
}

async function resolveCaptureGeneration(ctx: ClickDecisionContext, version: LoadedFlowVersion): Promise<string | null> {
  const { env, c, options, timingOn, defer } = ctx.state;
  if (options.dryRun) return null;
  if (options.preloadedBundle && options.preloadedBundle.captureEnabled === false) return null;
  const opts = { ...(version.v === 2 ? { verifiedDeliveryVersion: version } : {}), defer };
  const capture = await timed(timingOn, c, "capture-authority", () =>
    readTrustedCapture(
      env,
      { campaignId: version.campaignId, flowId: version.flowId, schemaRevision: version.schemaRevision },
      opts,
    ),
  );
  return capture?.generation ?? null;
}

async function buildV2DeliveryInput(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig | null,
  selectedFlow: FlowConfig,
  runtime: RuntimeSettings,
  version: LoadedFlowVersion,
) {
  const { state, clickId, sourceId, clickCost, normalizedInput, dims, isBot, privacyCollectionAllowed, requestUrl } =
    ctx;
  const macros = Object.fromEntries(INBOUND_PARAMETER_KEYS.map((key) => [key, normalizedInput.canonical[key]]));
  const [{ browser, targetBinding }, captureGeneration] = await Promise.all([
    resolveV2TargetBinding(ctx, payload, campaignCfg, selectedFlow, runtime),
    resolveCaptureGeneration(ctx, version),
  ]);
  const device: IndependentDimensions["device"] = isBot ? "bot" : dims.device === "other" ? "unknown" : dims.device;
  return {
    browser,
    targetBinding,
    deliveryInput: {
      root: { ...payload, clickId, flowId: selectedFlow.flowId, sourceId, issuedAt: new Date().toISOString() },
      audience: requestUrl.origin,
      macros: { ...macros, source: sourceId, cost: decimalClickCost(clickCost) },
      privacy: privacyCollectionAllowed,
      collectClicks: selectedFlow.collectClicks !== false,
      dimensions: { country: dims.country, device, os: dims.os, browser: dims.browser },
      captureGeneration,
      binding: targetBinding,
      defer: state.defer,
      dryRun: state.options.dryRun ?? false,
    },
  };
}

function writeV2ClickRow(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  selectedFlow: FlowConfig,
  result: Extract<DeliveryRuntimeResult | IndependentRuntimeResult, { ok: true }>,
  routeReadyMs: number,
  workerMsV2: number,
  entryCost: number,
  globalUniqueBit: number,
  kernelRouteContext: Record<string, string>,
  streamUniqueFor: StreamUniqueBitFn,
): void {
  const { state, clickId, sourceId, subId, dims, isBotFinal, uniqueness, collection, writeClick } = ctx;
  writeClick({
    routeReadyMs,
    ...collection,
    context: {
      ...collection.context,
      ...kernelRouteContext,
      outboundAction: result.landingId ? "landing" : "redirect",
      ...(result.url ? { destinationUrl: result.url.slice(0, 512) } : {}),
    },
    campaignId: payload.campaignId,
    clickId,
    offerId: result.actualOfferId,
    flowId: selectedFlow.flowId,
    landingId: result.landingId,
    sourceId,
    subId,
    country: dims.country,
    device: isBotFinal ? "bot" : dims.device,
    os: dims.os,
    browser: dims.browser,
    isBot: isBotFinal ? "1" : "0",
    referrer: dims.referrer,
    ts: new Date().toISOString(),
    isUnique: uniqueness.unique ? 1 : 0,
    streamUnique: streamUniqueFor(payload.campaignId, selectedFlow.flowId),
    globalUnique: globalUniqueBit,
    bridgeTimeMs: workerMsV2,
    httpStatus: result.response.status,
    ...clickPhaseSegments(state.c),
    cost: entryCost,
    revenue: 0,
  });
}

function appendV2CookiesAndTiming(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  selectedFlow: FlowConfig,
  browser: Awaited<ReturnType<typeof resolveV2TargetBinding>>["browser"],
  targetBinding: Awaited<ReturnType<typeof resolveV2TargetBinding>>["targetBinding"],
  finalCookies: boolean,
  workerMsV2: number,
): void {
  const { state, clickId, privacyCollectionAllowed, uniqueness } = ctx;
  const { c } = state;
  if (browser && targetBinding && finalCookies && privacyCollectionAllowed) {
    c.header("Set-Cookie", visitorCookie(browser.token), { append: true });
  }
  const canSetCt =
    runtime.main.trackingCookies &&
    uniqueness.uniqueStub &&
    selectedFlow.collectClicks !== false &&
    finalCookies &&
    privacyCollectionAllowed;
  if (canSetCt) {
    c.header("Set-Cookie", `ct=${clickId}; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, { append: true });
  }
  c.header("Server-Timing", `worker;dur=${workerMsV2.toFixed(1)}`);
}

async function emitV2SuccessSideEffects(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  payload: Ct3TokenPayload,
  selectedFlow: FlowConfig,
  parents: readonly FlowSelectionResult[],
  observedParents: readonly FlowSelectionResult[],
  prepared: PreparedV2Entry,
  result: Extract<DeliveryRuntimeResult | IndependentRuntimeResult, { ok: true }>,
  browser: Awaited<ReturnType<typeof resolveV2TargetBinding>>["browser"],
  targetBinding: Awaited<ReturnType<typeof resolveV2TargetBinding>>["targetBinding"],
  routeReadyMs: number,
  entryCost: number,
  globalUniqueBit: number,
  kernelRouteContext: Record<string, string>,
  streamUniqueFor: StreamUniqueBitFn,
  reportDecision: ReportDecisionFn,
  markDelivered: () => void,
): Promise<void> {
  const { state, uniqueness } = ctx;
  const finalControls = prepared.kind === "v2" && prepared.result.ok ? prepared.result.deliveryControls : null;
  const finalObserve = prepared.kind !== "v2" || finalControls?.observe === true;
  const finalCookies = prepared.kind !== "v2" || finalControls?.cookies === true;
  if (prepared.kind === "v2") {
    const parentCampaignIds = await timed(state.timingOn, state.c, "parent-campaigns", () =>
      loadCurrentParentCampaignIds(ctx, observedParents),
    );
    if (parentCampaignIds) {
      await captureClickObservation(
        ctx,
        runtime,
        selectedFlow,
        payload.campaignId,
        parents,
        finalObserve,
        finalControls?.privacy === true,
        parentCampaignIds,
      );
    }
  }
  const workerMsV2 = Math.max(0, Math.round(performance.now() - state.t0));
  if (uniqueness.canCollectClick && selectedFlow.collectClicks !== false && finalObserve) {
    writeV2ClickRow(
      ctx,
      payload,
      selectedFlow,
      result,
      routeReadyMs,
      workerMsV2,
      entryCost,
      globalUniqueBit,
      kernelRouteContext,
      streamUniqueFor,
    );
  }
  appendV2CookiesAndTiming(ctx, runtime, selectedFlow, browser, targetBinding, finalCookies, workerMsV2);
  reportDecision({
    campaignId: payload.campaignId,
    flowId: selectedFlow.flowId,
    landingId: result.landingId,
    offerId: result.actualOfferId,
    token: result.entryToken,
    type: result.landingId ? "landing" : "redirect",
    url: result.url,
  });
  markDelivered();
}

async function prepareEntryForVersion(
  ctx: ClickDecisionContext,
  version: LoadedFlowVersion,
  deliveryInput: Awaited<ReturnType<typeof buildV2DeliveryInput>>["deliveryInput"],
  onBundleParts?: (parts: IndependentBundleParts) => void,
): Promise<PreparedV2Entry> {
  const { env, c, timingOn, options } = ctx.state;
  const bundle = options.preloadedBundle;
  const preloaded =
    bundle && version.v !== 2
      ? { meta: bundle.independentMeta[version.flowId], landings: bundle.landings }
      : undefined;
  return version.v === 2
    ? {
        kind: "v2",
        result: await timed(timingOn, c, "delivery-prepare", () =>
          prepareDeliveryEntry(env, { ...deliveryInput, version }),
        ),
      }
    : {
        kind: "legacy",
        result: await timed(timingOn, c, "delivery-prepare", () =>
          prepareIndependentEntry(env, { ...deliveryInput, version, preloaded, onBundleParts }),
        ),
      };
}

function scheduleBundlePublishIfColdMiss(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  version: LoadedFlowVersion,
  captureEnabled: boolean,
  capturedParts: IndependentBundleParts | null,
): void {
  const { env, defer, options } = ctx.state;
  if (options.preloadedBundle || !options.aliasBundleTarget || !ctx.live) return;
  const independentMeta = capturedParts
    ? {
        [capturedParts.flowId]: {
          currentFlow: capturedParts.currentFlow,
          eligibleLandingIds: capturedParts.eligibleLandingIds,
          eligibleOfferIds: capturedParts.eligibleOfferIds,
        },
      }
    : {};
  const landings = capturedParts?.landing ? { [capturedParts.landing.contentHash]: capturedParts.landing } : {};
  defer(
    publishLandingEntryBundle(env, options.aliasBundleTarget, {
      campaignId: payload.campaignId,
      liveConfig: ctx.live,
      flowVersion: version,
      independentMeta,
      landings,
      captureEnabled,
    }).catch(() => {}),
  );
}

async function maybeInjectV2LandingTelemetry(
  ctx: ClickDecisionContext,
  payload: Ct3TokenPayload,
  selectedFlow: FlowConfig,
  prepared: PreparedV2Entry,
): Promise<Response> {
  if (!prepared.result.ok) throw new Error("unreachable");
  const finalObserve = prepared.kind !== "v2" || prepared.result.deliveryControls?.observe === true;
  const result = prepared.result;
  const shouldInject =
    Boolean(result.landingId) &&
    !result.url &&
    !ctx.state.options.dryRun &&
    ctx.privacyCollectionAllowed &&
    ctx.uniqueness.canCollectClick &&
    selectedFlow.collectClicks !== false &&
    finalObserve;
  if (!shouldInject) return result.response;
  const { sub_id_1: subId1, sub_id_2: subId2 } = ctx.normalizedInput.canonical;
  return injectLandingTelemetryResponse(result.response, {
    secret: ctx.state.env.TELEMETRY_SIGNING_SECRET,
    clickId: ctx.clickId,
    campaignId: payload.campaignId,
    sourceId: ctx.sourceId,
    siteIdFields: { subId1, subId2, source: ctx.sourceId },
  });
}

/** Executes version 2 or independent landing/offer flow delivery. */
export async function deliverV2OrIndependentFlow(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  payload: Ct3TokenPayload,
  campaignCfg: CampaignConfig | null,
  selectedFlow: FlowConfig,
  parents: readonly FlowSelectionResult[],
  observedParents: readonly FlowSelectionResult[],
  entryCost: number,
  globalUniqueBit: number,
  kernelRouteContext: Record<string, string>,
  streamUniqueFor: StreamUniqueBitFn,
  reportDecision: ReportDecisionFn,
  markDelivered: () => void,
): Promise<Response> {
  const { c } = ctx.state;
  const failParents = () =>
    captureFailedDeliveryParents(ctx, runtime, selectedFlow, payload.campaignId, parents, observedParents);
  try {
    const version = await loadV2OrLegacyVersion(ctx, selectedFlow).catch(() => "err" as const);
    if (version === "err") {
      await failParents();
      return c.json({ ok: false, status: 503 }, 503);
    }
    if (!version || version.campaignId !== payload.campaignId) {
      await failParents();
      return c.json({ ok: false, status: 404 }, 404);
    }
    const { browser, targetBinding, deliveryInput } = await buildV2DeliveryInput(
      ctx,
      payload,
      campaignCfg,
      selectedFlow,
      runtime,
      version,
    );
    let capturedParts: IndependentBundleParts | null = null;
    const collectParts =
      !ctx.state.options.preloadedBundle && ctx.state.options.aliasBundleTarget
        ? (parts: IndependentBundleParts) => {
            capturedParts = parts;
          }
        : undefined;
    const prepared = await prepareEntryForVersion(ctx, version, deliveryInput, collectParts);
    ctx.state.mark("delivery-ready");
    const routeReadyMs = ctx.state.elapsedMs();
    if (!prepared.result.ok) {
      await failParents();
      const status = prepared.result.reason === "storage_unavailable" ? 503 : 404;
      return version.v === 2 && status === 404 ? c.body(null, 404) : c.json({ ok: false, status }, status);
    }
    scheduleBundlePublishIfColdMiss(ctx, payload, version, Boolean(deliveryInput.captureGeneration), capturedParts);
    await emitV2SuccessSideEffects(
      ctx,
      runtime,
      payload,
      selectedFlow,
      parents,
      observedParents,
      prepared,
      prepared.result,
      browser,
      targetBinding,
      routeReadyMs,
      entryCost,
      globalUniqueBit,
      kernelRouteContext,
      streamUniqueFor,
      reportDecision,
      markDelivered,
    );
    const finalResponse = await maybeInjectV2LandingTelemetry(ctx, payload, selectedFlow, prepared);
    return c.newResponse(finalResponse.body, finalResponse);
  } catch (error) {
    await failParents();
    console.error({ event: "delivery_v2_unexpected_error", error: String(error) });
    return c.json({ ok: false, status: 503 }, 503);
  }
}
