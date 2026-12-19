/**
 * Server-side Flow filter matcher with 60s unavailable-warning rate limiting and AE telemetry.
 * Kept separate from pure `flow-filter-runtime.ts` so `web/` typecheck does not pull in Worker bindings.
 */
import type { Env } from "../types";
import { parseFlowFilters } from "../../shared/flow-filters";
import type { NormalizedClickInput } from "./click-input";
import { ZERO_FLOW_CLICKS, type FlowClickCountMap } from "./flow-click-counts";
import type { FlowConfig } from "./flow-config";
import { evaluateFlowFilters, type FlowRecentVisits } from "./flow-filter-runtime";
import { writeFlowFilterUnavailablePoint } from "./flow-filter-telemetry";

const FLOW_FILTER_UNAVAILABLE_WARN_WINDOW_MS = 60_000;
const FLOW_FILTER_UNAVAILABLE_WARN_MAX_KEYS = 2_048;
const flowFilterUnavailableWarnAt = new Map<string, number>();

export function resetFlowFilterUnavailableWarnCacheForTest(): void {
  flowFilterUnavailableWarnAt.clear();
}

function shouldEmitFlowFilterUnavailableWarn(campaignId: string | null | undefined, nowMs: number): boolean {
  const key = campaignId || "__unknown__";
  const last = flowFilterUnavailableWarnAt.get(key);
  if (last !== undefined && nowMs - last < FLOW_FILTER_UNAVAILABLE_WARN_WINDOW_MS) {
    return false;
  }
  if (flowFilterUnavailableWarnAt.size >= FLOW_FILTER_UNAVAILABLE_WARN_MAX_KEYS) {
    const oldest = flowFilterUnavailableWarnAt.keys().next().value;
    if (oldest !== undefined) flowFilterUnavailableWarnAt.delete(oldest);
  }
  flowFilterUnavailableWarnAt.set(key, nowMs);
  return true;
}

/** 只在 shouldEmitFlowFilterUnavailableWarn 放行（每 campaign 60s）后调用：把不可用观测写成 AE 遥测。 */
function emitUnavailableRowTelemetry(
  env: Pick<Env, "FLOW_REGEX_ENABLED" | "CACHE_AE"> | undefined,
  campaignId: string | null | undefined,
  flowId: string,
  rawReasons: Array<string | null>,
  count: number,
  nowMs: number,
): void {
  const unique: string[] = [];
  for (const reason of rawReasons) if (reason) unique.push(reason);
  writeFlowFilterUnavailablePoint(env?.CACHE_AE, {
    campaignId: campaignId ?? null,
    flowId,
    reason: [...new Set(unique)].join(",") || "unavailable",
    count,
    at: nowMs,
  });
}

/** All click paths share the validated v2/legacy filter evaluator. Unavailable rules never admit a Flow. */
export function matchesNormalizedFlow(
  flow: FlowConfig,
  input: NormalizedClickInput,
  unique: boolean,
  counts: FlowClickCountMap | null,
  recentVisits?: FlowRecentVisits,
  env?: Pick<Env, "FLOW_REGEX_ENABLED" | "CACHE_AE">,
): boolean {
  const nowMs = Number.isFinite(input.now) ? input.now : Date.now();
  const parsed = parseFlowFilters(flow.filters);
  if (!parsed.ok) {
    if (shouldEmitFlowFilterUnavailableWarn(flow.campaignId, nowMs)) {
      console.warn({
        event: "flow_filter_unavailable",
        campaignId: flow.campaignId ?? null,
        flowId: flow.flowId,
        reason: "invalid_configuration",
      });
      // #1190 D4 F3：同样受限频闸门，把不可用观测提升为 AE 遥测（非阻塞、可被探针/看板读取）。
      writeFlowFilterUnavailablePoint(env?.CACHE_AE, {
        campaignId: flow.campaignId ?? null,
        flowId: flow.flowId,
        reason: "invalid_configuration",
        count: 1,
        at: nowMs,
      });
    }
    return false;
  }
  const result = evaluateFlowFilters(parsed.config, input, {
    unique,
    clickCounts: counts?.get(flow.flowId) ?? (counts ? ZERO_FLOW_CLICKS : undefined),
    ...(recentVisits ? { recentVisits } : {}),
    ...(env ? { env } : {}),
  });
  const unavailable = result.rows.filter((row) => row.state === "unavailable");
  if (unavailable.length && shouldEmitFlowFilterUnavailableWarn(flow.campaignId, nowMs)) {
    console.warn({
      event: "flow_filter_unavailable",
      campaignId: flow.campaignId ?? null,
      flowId: flow.flowId,
      reasons: unavailable.map((row) => ({ type: row.type, reason: row.reason })),
    });
    // #1190 D4 F3：同样受限频闸门，把不可用观测提升为 AE 遥测（非阻塞、可被探针/看板读取）。
    emitUnavailableRowTelemetry(
      env,
      flow.campaignId,
      flow.flowId,
      unavailable.map((row) => row.reason),
      unavailable.length,
      nowMs,
    );
  }
  return result.state === "match";
}
