/**
 * Per-request memoized bot list/heuristic matchers to avoid scanning UA/IP rules multiple times per click.
 *
 * @module routes/click/bot-signals
 */

import { matchesConfiguredUa } from "../../../shared/bot-ua";
import { isLikelyBot } from "../../lib/dimensions";
import { ipMatchesList } from "../../lib/runtime-settings";
import type { ClickRuntimeState, RuntimeSettings } from "./types";

/** Evaluates and caches `isLikelyBot(ua)` once per click request. */
export function getClickLikelyBot(state: ClickRuntimeState, ua: string): boolean {
  if (state.botMatchCache.likelyBot === undefined) {
    state.botMatchCache.likelyBot = isLikelyBot(ua);
  }
  return state.botMatchCache.likelyBot;
}

/** Evaluates and caches `matchesConfiguredUa(ua, runtime.bots)` once per click request. */
export function getClickUaListMatch(state: ClickRuntimeState, ua: string, runtime: RuntimeSettings): boolean {
  if (state.botMatchCache.uaListMatch === undefined) {
    state.botMatchCache.uaListMatch = matchesConfiguredUa(ua, runtime.bots);
  }
  return state.botMatchCache.uaListMatch;
}

/** Evaluates and caches configured bot IP list matching once per click request. */
export function getClickIpListMatch(state: ClickRuntimeState, ip: string, runtime: RuntimeSettings): boolean {
  if (state.botMatchCache.ipListMatch === undefined) {
    const bots = runtime.bots;
    state.botMatchCache.ipListMatch = Boolean(bots.enableIpList && ip && ipMatchesList(ip, bots.extraIpList));
  }
  return state.botMatchCache.ipListMatch;
}

/**
 * Memoized equivalent of `isLikelyBot(ua) || isConfiguredBot(ua, ip, runtime)`.
 * Short-circuits on cheap checks while reusing cached UA/IP list results across uniqueness,
 * bot-evidence evaluation, and blocked-click telemetry.
 */
export function isBaseClickBot(state: ClickRuntimeState, ua: string, ip: string, runtime: RuntimeSettings): boolean {
  if (getClickLikelyBot(state, ua)) return true;
  if (runtime.bots.emptyUaAsBot && !(ua || "").trim()) return true;
  if (getClickUaListMatch(state, ua, runtime)) return true;
  return getClickIpListMatch(state, ip, runtime);
}

/** Returns all three list/heuristic flags (each computed at most once per click) for `evaluateBotEvidence`. */
export function resolveClickBotListMatches(
  state: ClickRuntimeState,
  ua: string,
  ip: string,
  runtime: RuntimeSettings,
): { likelyBot: boolean; uaListMatch: boolean; ipListMatch: boolean } {
  return {
    likelyBot: getClickLikelyBot(state, ua),
    uaListMatch: getClickUaListMatch(state, ua, runtime),
    ipListMatch: getClickIpListMatch(state, ip, runtime),
  };
}
