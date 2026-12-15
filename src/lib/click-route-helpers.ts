/**
 * src/lib/click-route-helpers.ts —— 点击路由辅助投影与隐私/Bot/成本/IP富化纯函数（SSOT）。
 * 供 src/routes/click.ts 与测试复用，保持路由层瘦身且零行为漂移。
 */
import type { IpReputation } from "../../shared/ip-reputation";
import type { ClickAnalyticsRow } from "./ae";
import { evaluateBotEvidence, type BotEvidenceSettings, type BotEvidenceSource } from "./bot-evidence";
import type { CampaignConfig } from "./campaign-config";
import { normalizeClickInput, type NormalizedClickInput } from "./click-input";
import type { ClickRequestContext } from "./click-request-context";
import { resolveClickCost as resolveClickCostModel } from "./cost-model";
import type { FlowConfig } from "./flow-config";
import { matchesNormalizedFlow } from "./click-legacy-snapshots";
import { ipReputationContext } from "./ip-reputation";
import { resolveAliasParam, type RuntimeSettings } from "./runtime-settings";
import type { BotSettings } from "./settings";

export function resolvePrivacyCollectionAllowed(
  privacy: RuntimeSettings["privacy"] | undefined,
  header: (name: string) => string | undefined,
): boolean {
  if (privacy?.allowCollectingData !== true) return false;
  if (privacy.consentMode !== "enforce") return true;

  const cookieHeader = header("cookie") ?? "";
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (name === "tc_consent" && val.toLowerCase() === "denied") {
      return false;
    }
  }

  if (privacy.honorGpc) {
    const gpc = header("sec-gpc")?.trim();
    const dnt = header("dnt")?.trim();
    if (gpc === "1" || dnt === "1") return false;
  }

  return true;
}

export function botEvidenceSettingsFrom(bots: BotSettings): BotEvidenceSettings {
  return {
    emptyUaAsBot: bots.emptyUaAsBot,
    enableUserAgentList: bots.enableUserAgentList,
    extraSignatures: bots.extraSignatures,
    uaRules: bots.uaRules,
    enableIpList: bots.enableIpList,
    extraIpList: bots.extraIpList,
    enableDatacenterAsnList: bots.enableDatacenterAsnList,
    customAsnList: bots.customAsnList,
    enableTrustedBotList: bots.enableTrustedBotList,
    trustedAsnList: bots.trustedAsnList,
    trustedIpList: bots.trustedIpList,
  };
}

export function flowMatches(
  flow: FlowConfig,
  dims: { country: string; device: string; subId: string; keyword: string },
  sourceId: string,
  unique = true,
  flowClicksToday: Map<string, number> | null = null,
): boolean {
  const input = normalizeClickInput({
    url: new URL("https://input.example/"),
    cf: { country: dims.country },
    sourceFallback: sourceId,
  });
  const available = (value: string) => ({ state: "available" as const, value });
  const values = {
    ...input.values,
    device: available(dims.device),
    subid: available(dims.subId),
    keyword: available(dims.keyword),
  };
  const counts = flowClicksToday
    ? new Map([...flowClicksToday].map(([id, value]) => [id, { per_hour: value, rolling_24h: value, all_time: value }]))
    : null;
  return matchesNormalizedFlow(flow, { ...input, values }, unique, counts);
}

export function resolveClickCost(
  campaignCfg: CampaignConfig | null | undefined,
  runtime: RuntimeSettings,
  requestUrl: URL,
  input?: NormalizedClickInput,
  bot?: { isBot: boolean },
): number {
  const paramCost = campaignCfg?.costAuto
    ? input
      ? input.canonical.cost
      : resolveAliasParam(requestUrl, runtime, "cost")
    : "";
  return resolveClickCostModel(
    {
      model: campaignCfg?.costModel ?? "cpc",
      staticCost: Number(campaignCfg?.cost),
      costAuto: Boolean(campaignCfg?.costAuto),
    },
    {
      paramCost,
      isBot: bot?.isBot ?? false,
      skipBotCost: runtime.bots?.skipBotCost === true,
    },
  );
}

export function enrichClickRowWithIpReputation(
  row: ClickAnalyticsRow,
  rep: IpReputation | null,
  carrier: string | null,
  botSourceBase: Omit<BotEvidenceSource, "ipReputationHosting">,
  botSettings: BotSettings,
): ClickAnalyticsRow {
  if (!rep && !carrier) return row;
  const nextReqCtx: ClickRequestContext = {
    ...(row.requestContext ?? {}),
    ...(rep ? ipReputationContext(rep) : {}),
    ...(carrier && !row.requestContext?.mobileOperator ? { mobileOperator: carrier } : {}),
  };
  let nextBotScore = row.botScore;
  if (rep?.ipClass === "hosting") {
    const ev = evaluateBotEvidence(
      { ...botSourceBase, ipReputationHosting: true },
      botEvidenceSettingsFrom(botSettings),
    );
    if (ev.reasons.length) nextReqCtx.bot_reason = ev.reasons;
    nextReqCtx.bot_score = ev.score;
    nextBotScore = ev.score;
  }
  return {
    ...row,
    ipScore: rep?.score ?? row.ipScore,
    ...(nextBotScore !== undefined ? { botScore: nextBotScore } : {}),
    requestContext: nextReqCtx,
  };
}
