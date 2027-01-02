/**
 * Entry configuration loading, explicit flow/campaign validation, and entry blocklist enforcement.
 *
 * @module routes/click/entry-phase
 */

import type { Ct3TokenPayload } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import type { FlowConfig } from "../../lib/flow-config";
import { createD1RoutingConfigAdapter } from "../../lib/routing-config-port";
import { hotPathReadMode } from "../../lib/hot-path-session";
import {
  flowRuntimeUnavailable,
  loadCampaignConfig,
  loadCampaignFlows,
  loadOffer,
  type OfferRecord,
} from "../../lib/click-legacy-snapshots";
import type { ClickRequestContext } from "../../lib/click-request-context";
import { matchBlockingRule, safeBlockRedirect } from "../../lib/list-rules";
import { loadRuntimeSettings } from "../../lib/runtime-settings";
import { collectClickSpan, timedClickPhase as timed } from "../../lib/click-telemetry";
import type { LiveConfig } from "../../lib/live-config-cache";
import type { IpReputation } from "../../../shared/ip-reputation";
import { recordBlockedClick } from "./telemetry";
import type { ClickDimensions, ClickRuntimeState, ClickSystemLogEntry, RuntimeSettings } from "./types";

async function loadLiveConfigFromD1(
  state: ClickRuntimeState,
  campaignId: string,
): Promise<{ ok: true; live: LiveConfig } | { ok: false; response: Response }> {
  const { env, c, timingOn, cacheBase, defer, observeConfig, configReads } = state;
  if (!env.DB) return { ok: true, live: null };
  const cfMeta = (c.req.raw as Request & { cf?: { continent?: string; colo?: string } }).cf;
  try {
    const cfgRead = await timed(timingOn, c, "d1-live-config", () =>
      createD1RoutingConfigAdapter(env, {
        readMode: hotPathReadMode(env.CLICK_READ_MODE),
        onSource: (s) => {
          state.cfgSrc = s;
        },
        cacheBase,
        defer,
        observe: observeConfig(configReads),
        continent: cfMeta?.continent,
        colo: cfMeta?.colo,
      }).load(campaignId),
    );
    if (cfgRead.source === "none" && cfgRead.reason !== "binding_missing") {
      return {
        ok: false,
        response: c.json({ ok: false, status: 503, error: "Live routing configuration unavailable" }, 503),
      };
    }
    return { ok: true, live: cfgRead.source === "d1-live-config" ? cfgRead.live : null };
  } catch {
    return {
      ok: false,
      response: c.json({ ok: false, status: 503, error: "Live routing configuration unavailable" }, 503),
    };
  }
}

/**
 * Loads entry campaign live config, flows, fallback offer, and runtime settings.
 *
 * @param state Per-request runtime state.
 * @param entryPayload Verified inbound token payload.
 * @param logSystem System log helper.
 * @returns Loaded entry configuration bundle or a 404/503 `Response`.
 */
export async function loadEntryConfigPhase(
  state: ClickRuntimeState,
  entryPayload: Ct3TokenPayload,
  logSystem: (entry: ClickSystemLogEntry) => void,
): Promise<
  | {
      ok: true;
      entryPayload: Ct3TokenPayload;
      live: LiveConfig;
      entryTokenOffer: OfferRecord | null;
      entryCampaignCfg: CampaignConfig | null;
      entryFlows: FlowConfig[];
      runtime: RuntimeSettings;
    }
  | { ok: false; response: Response }
> {
  const { env, c, options } = state;
  const bundle =
    options.preloadedBundle && options.preloadedBundle.campaignId === entryPayload.campaignId
      ? options.preloadedBundle
      : null;
  let live: LiveConfig;
  if (bundle) {
    live = bundle.liveConfig;
    state.cfgSrc = "cache";
    state.liveConfigsByCampaign.set(entryPayload.campaignId, live);
    collectClickSpan(c, "cfg-src:lp-bundle", 0);
  } else {
    const d1Res = await loadLiveConfigFromD1(state, entryPayload.campaignId);
    if (!d1Res.ok) return d1Res;
    live = d1Res.live;
    if (live) {
      state.liveConfigsByCampaign.set(entryPayload.campaignId, live);
      collectClickSpan(c, `cfg-src:${state.cfgSrc}`, 0);
    }
  }
  state.mark("config-loaded");
  if (env.DB && !live) {
    logSystem({
      category: "click_404",
      action: "not_found",
      status: 404,
      error: "Campaign not found or inactive",
      campaignId: entryPayload.campaignId,
    });
    return { ok: false, response: c.json({ ok: false, status: 404 }, 404) };
  }
  const resolvedPayload =
    options.publicCampaignEntry && live
      ? {
          ...entryPayload,
          offerId: String(live.campaign.default_offer_id ?? ""),
          sourceId: String(live.campaign.default_source_id ?? ""),
        }
      : entryPayload;
  const [entryTokenOffer, entryCampaignCfg, entryFlows, runtime] = await Promise.all([
    env.DB ? null : loadOffer(env, resolvedPayload.offerId),
    live ? live.campaignConfig : loadCampaignConfig(env, resolvedPayload.campaignId),
    live ? live.flows : loadCampaignFlows(env, resolvedPayload.campaignId),
    live ? live.runtimeSettings : loadRuntimeSettings(env),
  ]);
  state.configLoadedMs = state.elapsedMs();
  return { ok: true, entryPayload: resolvedPayload, live, entryTokenOffer, entryCampaignCfg, entryFlows, runtime };
}

/**
 * Validates that any explicit flow ID and the entry campaign itself are active.
 *
 * @param state Per-request runtime state.
 * @param resolvedPayload Resolved entry payload.
 * @param entryCampaignCfg Entry campaign configuration.
 * @param entryFlows Entry campaign flows.
 * @param logSystem System log helper.
 * @returns 404 `Response` if inactive/missing, or `null` to proceed.
 */
export function validateEntryFlowAndCampaign(
  state: ClickRuntimeState,
  resolvedPayload: Ct3TokenPayload,
  entryCampaignCfg: CampaignConfig | null,
  entryFlows: FlowConfig[],
  logSystem: (entry: ClickSystemLogEntry) => void,
): Response | null {
  const { c } = state;
  const explicitFlow = resolvedPayload.flowId
    ? entryFlows.find((flow) => flow.flowId === resolvedPayload.flowId)
    : undefined;
  if (
    resolvedPayload.flowId &&
    (!explicitFlow || explicitFlow.state !== "active" || flowRuntimeUnavailable(explicitFlow))
  ) {
    logSystem({
      category: "click_404",
      action: "not_found",
      status: 404,
      error: "Explicit flow missing or inactive",
      campaignId: resolvedPayload.campaignId,
      flowId: resolvedPayload.flowId,
    });
    return c.json({ ok: false, status: 404 }, 404);
  }
  if (entryCampaignCfg?.state && entryCampaignCfg.state !== "active") {
    logSystem({
      category: "click_404",
      action: "not_found",
      status: 404,
      error: `Campaign state=${entryCampaignCfg.state}`,
      campaignId: resolvedPayload.campaignId,
    });
    return c.json({ ok: false, status: 404 }, 404);
  }
  return null;
}

/**
 * Enforces campaign blacklist/whitelist rules and emits blocked click telemetry when matched.
 *
 * @param state Per-request runtime state.
 * @param entryPayload Resolved entry payload.
 * @param entryCampaignCfg Entry campaign configuration.
 * @param runtime Loaded runtime settings.
 * @param dims Extracted click dimensions.
 * @param ip Client IP address.
 * @param ua Client User-Agent header.
 * @param ipClassForRules IP class exposed to rules if enforcement is enabled.
 * @param ipReputation Resolved IP reputation if available.
 * @param blockedRequestContext Privacy-filtered request context.
 * @param clickId Generated click ID.
 * @param logSystem System log helper.
 * @returns 302/404 `Response` if blocked, or `null` if allowed.
 */
export function checkEntryStateAndBlocklist(
  state: ClickRuntimeState,
  entryPayload: Ct3TokenPayload,
  entryCampaignCfg: CampaignConfig | null,
  runtime: RuntimeSettings,
  dims: ClickDimensions,
  ip: string,
  ua: string,
  ipClassForRules: string | undefined,
  ipReputation: IpReputation | null,
  blockedRequestContext: ClickRequestContext,
  clickId: string,
  logSystem: (entry: ClickSystemLogEntry) => void,
): Response | null {
  const { c, input } = state;
  const entryBlockRule = entryCampaignCfg
    ? matchBlockingRule(
        {
          listMode: entryCampaignCfg.listMode ?? "blacklist",
          blacklist: entryCampaignCfg.blacklist ?? [],
          whitelist: entryCampaignCfg.whitelist ?? [],
        },
        {
          ip,
          country: dims.country,
          ua,
          referrer: dims.referrer,
          ipClass: ipClassForRules,
          subId1: input.url.searchParams.get("sub_id_1") ?? input.url.searchParams.get("sub1") ?? undefined,
          subId2: input.url.searchParams.get("sub_id_2") ?? input.url.searchParams.get("sub2") ?? undefined,
          subId3: input.url.searchParams.get("sub_id_3") ?? input.url.searchParams.get("sub3") ?? undefined,
        },
      )
    : null;
  if (!entryBlockRule) return null;
  const blockReason = entryBlockRule.value ? `${entryBlockRule.type}:${entryBlockRule.value}` : "whitelist_gate";
  recordBlockedClick(
    state,
    dims,
    ua,
    ip,
    runtime,
    ipReputation,
    blockedRequestContext,
    clickId,
    entryPayload.campaignId,
    blockReason,
  );
  const target = safeBlockRedirect(entryCampaignCfg?.blockRedirect);
  if (target) {
    logSystem({
      category: "click_blocked",
      action: "block_redirect",
      status: 302,
      error: `Blocked (${blockReason})`,
      campaignId: entryPayload.campaignId,
      url: target,
    });
    c.header("Cache-Control", "no-store");
    return c.redirect(target, 302);
  }
  logSystem({
    category: "click_blocked",
    action: "blocked_404",
    status: 404,
    error: `Blocked (${blockReason})`,
    campaignId: entryPayload.campaignId,
  });
  return c.json({ ok: false, status: 404 }, 404);
}
