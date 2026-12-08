/**
 * click-state-tier.ts —— #1033 点击状态分档与零 I/O 契约（edge / tracked / exact）。
 *
 * 依据 Campaign 实际启用的特性，将每条点击请求确定性分类为三档之一：
 * - `edge`    ：纯边缘跳转（无 uniqueness filter、无 bindVisitors、无 flow click cap），热路径零同步 DO/D1 I/O；
 * - `tracked` ：标准追踪（需归因/判重但无强一致访客绑定或全局流上限），DO 判重可异步化，主路径零阻塞；
 * - `exact`   ：强一致状态（启用 bindVisitors 或 active flow 含 limit_clicks / uniqueness filter），需同步 DO 判定。
 *
 * 同时提供每档的理论 Cloudflare 边际资源预算（供 #1035 成本/性能驾驶舱按 Campaign 展示）。
 */
import type { CampaignConfig } from "./campaign-config";
import type { FlowConfig } from "./flow-config";
import { parseFlowFilters } from "../../shared/flow-filters";

export type ClickStateTier = "edge" | "tracked" | "exact";
export type ClickStatePolicy = "auto" | ClickStateTier;

export interface ClickTierClassification {
  tier: ClickStateTier;
  reasons: string[];
  syncDoRequired: boolean;
  /** 每千次点击的理论 DO 请求预算（供驾驶舱成本估算）。 */
  estimatedDoPer1kClicks: number;
}

function detectStatefulFilters(flows: readonly Pick<FlowConfig, "state" | "filters" | "actionType">[]) {
  let hasUniqueness = false;
  let hasLimitClicks = false;
  let hasTransferFlow = false;
  for (const flow of flows) {
    if (flow.state !== "active") continue;
    if (flow.actionType === "send_to_campaign") hasTransferFlow = true;
    if (!flow.filters) continue;
    const parsed = parseFlowFilters(flow.filters);
    if (!parsed.ok) continue;
    for (const row of parsed.config.rows) {
      if (row.type === "uniqueness") hasUniqueness = true;
      if (row.type === "limit_clicks") hasLimitClicks = true;
    }
  }
  return { hasUniqueness, hasLimitClicks, hasTransferFlow };
}

function collectExactReasons(
  campaign: Pick<CampaignConfig, "bindVisitors" | "statePolicy"> | null | undefined,
  flows: readonly Pick<FlowConfig, "state" | "filters" | "actionType">[],
): { reasons: string[]; hasLimitClicks: boolean } {
  const reasons: string[] = [];
  if (campaign?.bindVisitors) reasons.push(`bind_visitors:${campaign.bindVisitors}`);
  const { hasUniqueness, hasLimitClicks, hasTransferFlow } = detectStatefulFilters(flows);
  if (hasUniqueness) reasons.push("flow_filter:uniqueness");
  if (hasLimitClicks) reasons.push("flow_filter:limit_clicks");
  if (hasTransferFlow) reasons.push("flow_action:send_to_campaign");
  return { reasons, hasLimitClicks };
}

export function classifyCampaignClickTier(
  campaign: Pick<CampaignConfig, "bindVisitors" | "statePolicy"> | null | undefined,
  flows: readonly Pick<FlowConfig, "state" | "filters" | "actionType">[] = [],
  opts: { allowCollectingData?: boolean; envOverride?: "auto" | "exact"; hasS2sIntegration?: boolean } = {},
): ClickTierClassification {
  if (opts.allowCollectingData === false) {
    return { tier: "edge", reasons: ["privacy_no_collect"], syncDoRequired: false, estimatedDoPer1kClicks: 0 };
  }
  if (opts.envOverride === "exact") {
    return { tier: "exact", reasons: ["env_override:exact"], syncDoRequired: true, estimatedDoPer1kClicks: 1000 };
  }
  const { reasons, hasLimitClicks } = collectExactReasons(campaign, flows);
  // 功能不降级铁律：有 uniqueness / bindVisitors / limit_clicks / 转走链时强制 exact，即使显式配置 edge 也不降级。
  if (reasons.length > 0) {
    return { tier: "exact", reasons, syncDoRequired: true, estimatedDoPer1kClicks: hasLimitClicks ? 2000 : 1000 };
  }
  const policy = campaign?.statePolicy ?? "auto";
  if (policy === "exact") {
    return { tier: "exact", reasons: ["policy:exact"], syncDoRequired: true, estimatedDoPer1kClicks: 1000 };
  }
  if (policy === "edge") {
    return { tier: "edge", reasons: ["policy:edge"], syncDoRequired: false, estimatedDoPer1kClicks: 0 };
  }
  const trackedReason =
    policy === "tracked" ? "policy:tracked" : opts.hasS2sIntegration ? "s2s_integration" : "standard_async_tracking";
  return { tier: "tracked", reasons: [trackedReason], syncDoRequired: false, estimatedDoPer1kClicks: 500 };
}
