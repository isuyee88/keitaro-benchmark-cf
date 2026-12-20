/**
 * Cross-campaign `send_to_campaign` transfer traversal and cap reservation refund handling.
 *
 * @module routes/click/flow-traversal
 */

import type { FlowConfig } from "../../lib/flow-config";
import type { OfferRecord } from "../../lib/click-legacy-snapshots";
import { resolveBundleEpochFromConfigReads } from "../../lib/click-kernel-canary";
import { readLiveClickConfigCached, type LiveConfig } from "../../lib/live-config-cache";
import { followCampaignTransfers, type CampaignTransferDecision } from "../../lib/campaign-transfer";
import type { FlowRecentVisits } from "../../lib/flow-filter-runtime";
import { resolveFlowTarget } from "../../../shared/flow-schema";
import { matchBlockingRule } from "../../lib/list-rules";
import { timedClickPhase as timed } from "../../lib/click-telemetry";
import type { IpReputation } from "../../../shared/ip-reputation";
import { releaseFlowCap } from "./flow-cap";
import { selectFlowForCampaign } from "./flow-selection";
import { recordBlockedClick } from "./telemetry";
import type { ClickDecisionContext, ConfigCacheReads, FlowSelectionResult, RuntimeSettings } from "./types";

async function loadAndSelectTransferCampaign(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  ipReputation: IpReputation | null,
  blockedRequestContext: ClickDecisionContext["requestContext"],
  cookieRecentVisits: FlowRecentVisits | undefined,
  campaignId: string,
  decision: (value: FlowSelectionResult) => CampaignTransferDecision<FlowSelectionResult>,
): Promise<CampaignTransferDecision<FlowSelectionResult> | null> {
  const { state, entryPayload, clickId, sourceId, ip, ua, dims, ipClassForRules } = ctx;
  const { env, cacheBase, defer, observeConfig } = state;
  let current: LiveConfig;
  const reads: ConfigCacheReads = {};
  state.transferReads.push(reads);
  try {
    current = await readLiveClickConfigCached(
      env,
      campaignId,
      "replica",
      undefined,
      (source) => {
        state.transferConfigSources.push(source);
      },
      cacheBase,
      defer,
      observeConfig(reads),
      (state.c.req.raw as Request & { cf?: { continent?: string } }).cf?.continent,
    );
  } catch {
    state.routingStorageUnavailable = true;
    throw new Error("Live routing storage unavailable");
  }
  if (!current) return null;
  state.liveConfigsByCampaign.set(campaignId, current);
  const { campaignConfig: campaignCfg, flows } = current;
  if (!campaignCfg || campaignCfg.campaignId !== campaignId || campaignCfg.state !== "active") return null;
  const transferBlock = matchBlockingRule(
    {
      listMode: campaignCfg.listMode ?? "blacklist",
      blacklist: campaignCfg.blacklist ?? [],
      whitelist: campaignCfg.whitelist ?? [],
    },
    { ip, country: dims.country, ua, referrer: dims.referrer, ipClass: ipClassForRules },
  );
  if (transferBlock) {
    recordBlockedClick(
      state,
      dims,
      ua,
      ip,
      runtime,
      ipReputation,
      blockedRequestContext,
      clickId,
      campaignId,
      transferBlock.value ? `${transferBlock.type}:${transferBlock.value}` : "whitelist_gate",
    );
    return null;
  }
  return decision(
    await selectFlowForCampaign(
      ctx,
      runtime,
      cookieRecentVisits,
      {
        ...entryPayload,
        campaignId,
        flowId: "",
        landingId: "",
        offerId: String(current.campaign.default_offer_id ?? ""),
        sourceId,
      },
      campaignCfg,
      flows,
      null,
      resolveBundleEpochFromConfigReads(reads),
    ),
  );
}

function buildTraversalErrorResponse(
  c: ClickDecisionContext["state"]["c"],
  campaignId: string,
  status: 404 | 503,
  error: string,
  recordClickSystemLog: ClickDecisionContext["recordClickSystemLog"],
): { ok: false; response: Response } {
  recordClickSystemLog({
    category: "click_404",
    action: status === 503 ? "storage_unavailable" : "not_found",
    status,
    error,
    campaignId,
  });
  return { ok: false, response: c.json({ ok: false, status }, status) };
}

async function releaseTransferredParents(
  state: ClickDecisionContext["state"],
  parents: readonly FlowSelectionResult[],
): Promise<void> {
  for (const parent of parents) {
    await releaseFlowCap(state, parent.payload.campaignId, parent.selectedFlow?.flowId ?? "", parent.capReservationId);
  }
}

async function runTransferChain(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  first: FlowSelectionResult,
  ipReputation: IpReputation | null,
  blockedRequestContext: ClickDecisionContext["requestContext"],
  cookieRecentVisits: FlowRecentVisits | undefined,
  decision: (value: FlowSelectionResult) => CampaignTransferDecision<FlowSelectionResult>,
) {
  const { state, entryPayload, clickId, sourceId, clickCost, normalizedInput } = ctx;
  const { env, c, timingOn } = state;
  return timed(timingOn, c, "transfers", () =>
    followCampaignTransfers(
      env.DB,
      {
        root: {
          entryCampaignId: entryPayload.campaignId,
          clickId,
          sourceId,
          cost: clickCost,
          macros: normalizedInput.canonical,
        },
        initialDecision: decision(first),
      },
      (campaignId) =>
        loadAndSelectTransferCampaign(
          ctx,
          runtime,
          ipReputation,
          blockedRequestContext,
          cookieRecentVisits,
          campaignId,
          decision,
        ),
    ),
  );
}

/**
 * Executes entry flow selection and follows `send_to_campaign` transfer chains,
 * refunding parent flow cap reservations upon convergence or failure.
 *
 * @param ctx Shared click decision context.
 * @param runtime Loaded runtime settings.
 * @param entryFlows Entry campaign flows.
 * @param entryTokenOffer Fallback offer from inbound token.
 * @param ipReputation Resolved IP reputation if available.
 * @param blockedRequestContext Privacy-filtered request context for blocked transfer targets.
 * @param cookieRecentVisits Parsed recent visit timestamps.
 * @returns Terminal selection, parent transfer selections, entry kernel route, or an error `Response`.
 */
export async function executeFlowTraversal(
  ctx: ClickDecisionContext,
  runtime: RuntimeSettings,
  entryFlows: FlowConfig[],
  entryTokenOffer: OfferRecord | null,
  ipReputation: IpReputation | null,
  blockedRequestContext: ClickDecisionContext["requestContext"],
  cookieRecentVisits: FlowRecentVisits | undefined,
): Promise<
  | {
      ok: true;
      terminal: FlowSelectionResult;
      parents: readonly FlowSelectionResult[];
      entryKernelRoute: FlowSelectionResult["kernelRoute"];
    }
  | { ok: false; response: Response }
> {
  const { state, entryPayload, entryCampaignCfg, requestUrl, recordClickSystemLog } = ctx;
  const { c, timingOn } = state;
  let parents: readonly FlowSelectionResult[] = [];
  const decision = (value: FlowSelectionResult): CampaignTransferDecision<FlowSelectionResult> => {
    const target = resolveFlowTarget(value.selectedFlow ?? {}, requestUrl.toString());
    if (target.mode === "action" && target.actionType === "send_to_campaign") {
      parents = [...parents, value];
      return { kind: "transfer", targetCampaignId: value.selectedFlow?.actionPayload ?? "" };
    }
    return { kind: "terminal", value };
  };
  try {
    state.mark("pre-select-flow");
    const first = await timed(timingOn, c, "select-flow", () =>
      selectFlowForCampaign(
        ctx,
        runtime,
        cookieRecentVisits,
        entryPayload,
        entryCampaignCfg,
        entryFlows,
        entryTokenOffer,
      ),
    );
    state.mark("pre-transfers");
    const traversal = await runTransferChain(
      ctx,
      runtime,
      first,
      ipReputation,
      blockedRequestContext,
      cookieRecentVisits,
      decision,
    );
    await releaseTransferredParents(state, parents);
    if (!traversal.ok) {
      const status = traversal.reason === "storage_unavailable" || state.routingStorageUnavailable ? 503 : 404;
      return buildTraversalErrorResponse(
        c,
        entryPayload.campaignId,
        status,
        `Flow transfer failed: ${traversal.reason}`,
        recordClickSystemLog,
      );
    }
    return { ok: true, terminal: traversal.value, parents, entryKernelRoute: first.kernelRoute };
  } catch {
    await releaseTransferredParents(state, parents);
    const status = state.routingStorageUnavailable ? 503 : 404;
    return buildTraversalErrorResponse(
      c,
      entryPayload.campaignId,
      status,
      "Flow traversal error",
      recordClickSystemLog,
    );
  }
}
