import type { Env } from "../types";
import type { NetworkOfferParameter } from "./network-offer-parameters";
import type { OfferLandingMetadata } from "./offer-landing-metadata";
import { campaignConfigKey, type CampaignConfig } from "./campaign-config";
import { campaignFlowsKey, type FlowConfig } from "./flow-config";
import { flowModeUnavailable } from "../../shared/flow-schema";
import { parseFlowFilters } from "../../shared/flow-filters";
import type { NormalizedClickInput } from "./click-input";
import { evaluateFlowFilters, type FlowRecentVisits } from "./flow-filter-runtime";
import { ZERO_FLOW_CLICKS, type FlowClickCountMap } from "./flow-click-counts";
import { readKvJson } from "./kv-store";

export function flowRuntimeUnavailable(flow: FlowConfig): boolean {
  return (
    flowModeUnavailable(flow.landingOfferMode) ||
    ((flow.landingOfferMode === "independent" || flow.flowDeliveryVersion === 2) &&
      !/^[a-f0-9]{64}$/.test(flow.flowVersionId ?? ""))
  );
}

export interface OfferRecord extends OfferLandingMetadata {
  offerId: string;
  alias: string;
  url: string;
  campaignId: string;
  status?: string; // active | paused | archived；旧缓存缺省视为 active
  redirectType?: string; // 旧 KV/界外值按 HTTP 302 处理
  networkOfferParameters?: NetworkOfferParameter[];
}

// KV 缓存键：全量 offer 配置（alias→{url, offerId, campaignId}）。M2 由 seed 脚本预置。
function cacheKeyForOffer(offerId: string): string {
  return `offer:${offerId}`;
}

export async function loadOffer(env: Pick<Env, "DOMAIN_CONFIG_CACHE">, offerId: string): Promise<OfferRecord | null> {
  return readKvJson<OfferRecord>(env.DOMAIN_CONFIG_CACHE, cacheKeyForOffer(offerId));
}

/** Campaign 点击配置（状态/默认 source）。未配置/缓存缺失均返回 null，点击照常放行。 */
export async function loadCampaignConfig(
  env: Pick<Env, "DOMAIN_CONFIG_CACHE">,
  campaignId: string,
): Promise<CampaignConfig | null> {
  if (!campaignId) return null;
  return readKvJson<CampaignConfig>(env.DOMAIN_CONFIG_CACHE, campaignConfigKey(campaignId));
}

/** Campaign 下的 flow 快照（F3）。缺失/损坏视为无 flow 配置，回退 token 绑定 offer。
 * #101：旧 KV 快照 isDefault 存 boolean——JSON.parse 直通不经 toFlowConfig，
 * 此处归一化 boolean→三态数字（true→1/false→0/其余原样），决策链按 0/1/2 消费。 */
export async function loadCampaignFlows(
  env: Pick<Env, "DOMAIN_CONFIG_CACHE">,
  campaignId: string,
): Promise<FlowConfig[]> {
  if (!campaignId) return [];
  const parsed = await readKvJson<unknown>(env.DOMAIN_CONFIG_CACHE, campaignFlowsKey(campaignId));
  if (!Array.isArray(parsed)) return [];
  return parsed.map((f: Record<string, unknown>) => {
    // 旧快照 boolean（JSON 直通不经 toFlowConfig）→ 三态数字；其余按数字收敛。
    const raw = f.isDefault as unknown;
    const isDefault: FlowConfig["isDefault"] =
      raw === true ? 1 : raw === false ? 0 : (((Number(raw) || 0) === 2 ? 2 : Number(raw) === 1 ? 1 : 0) as 0 | 1 | 2);
    return { ...(f as unknown as FlowConfig), isDefault };
  });
}

/** All click paths share the validated v2/legacy filter evaluator. Unavailable rules never admit a Flow. */
export function matchesNormalizedFlow(
  flow: FlowConfig,
  input: NormalizedClickInput,
  unique: boolean,
  counts: FlowClickCountMap | null,
  recentVisits?: FlowRecentVisits,
): boolean {
  const parsed = parseFlowFilters(flow.filters);
  if (!parsed.ok) {
    console.warn({ event: "flow_filter_unavailable", flowId: flow.flowId, reason: "invalid_configuration" });
    return false;
  }
  const result = evaluateFlowFilters(parsed.config, input, {
    unique,
    clickCounts: counts?.get(flow.flowId) ?? (counts ? ZERO_FLOW_CLICKS : undefined),
    ...(recentVisits ? { recentVisits } : {}),
  });
  const unavailable = result.rows.filter((row) => row.state === "unavailable");
  if (unavailable.length)
    console.warn({
      event: "flow_filter_unavailable",
      flowId: flow.flowId,
      reasons: unavailable.map((row) => ({ type: row.type, reason: row.reason })),
    });
  return result.state === "match";
}
