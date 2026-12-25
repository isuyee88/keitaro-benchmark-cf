/**
 * Request normalization, bot-evidence evaluation, and Analytics Engine projection builder.
 *
 * @module routes/click/request-projection
 */

import type { Ct3TokenPayload } from "../../types";
import type { CampaignConfig } from "../../lib/campaign-config";
import { normalizeSourceId } from "../../lib/campaign-config";
import { loadSourceInboundAliases } from "../../lib/source-config";
import type { ClickRequestContext } from "../../lib/click-request-context";
import { botEvidenceSettingsFrom, resolveClickCost } from "../../lib/click-route-helpers";
import { enforceBotDecision, evaluateBotEvidence, type BotEvidenceSource } from "../../lib/bot-evidence";
import { ipReputationContext } from "../../lib/ip-reputation";
import { tlsLiteV1 } from "../../lib/tls-lite";
import { normalizeClickInput, type NormalizedClickInput } from "../../lib/click-input";
import { requestFilterValues } from "../../lib/request-filter-values";
import { INBOUND_PARAMETER_KEYS } from "../../../shared/flow-filters";
import { isBaseClickBot, resolveClickBotListMatches } from "./bot-signals";
import type { LiveConfig } from "../../lib/live-config-cache";
import type { IpReputation } from "../../../shared/ip-reputation";
import type { ClickCollectionPayload, ClickDimensions, ClickRuntimeState, RuntimeSettings } from "./types";

/** Result of normalizing the inbound click request and projecting analytics dimensions. */
export interface RequestProjectionResult {
  isBot: boolean;
  normalizedInput: NormalizedClickInput;
  flowInput: NormalizedClickInput;
  sourceId: string;
  subId: string;
  keyword: string;
  clickCost: number;
  requestContext: ClickRequestContext;
  collection: ClickCollectionPayload;
}

function evaluateProjectionBotSignals(
  state: ClickRuntimeState,
  runtime: RuntimeSettings,
  requestContext: ClickRequestContext,
  ip: string,
  ua: string,
  ipReputation: IpReputation | null,
) {
  const { env, input } = state;
  const verifiedBot = Boolean(
    (typeof requestContext.verifiedBotCategory === "string" && requestContext.verifiedBotCategory.trim()) ||
    requestContext.verifiedBot === true,
  );
  const botSourceBase: Omit<BotEvidenceSource, "ipReputationHosting"> = {
    ua,
    ip,
    asn: requestContext.asn as string | number | undefined,
    verifiedBotCategory: requestContext.verifiedBotCategory as string | undefined,
    botScore: requestContext.score as number | undefined,
    botVerified: requestContext.verifiedBot as boolean | undefined,
    clientTrustScore: requestContext.clientTrustScore as number | undefined,
    tlsVersion: requestContext.tlsVersion as string | undefined,
    clientTcpRtt: requestContext.clientTcpRtt as number | undefined,
    clientQuicRtt: requestContext.clientQuicRtt as number | undefined,
    httpProtocol: requestContext.httpProtocol as string | undefined,
    clientAcceptEncoding: requestContext.clientAcceptEncoding as string | undefined,
    acceptLanguageHeader: requestContext.acceptLanguage as string | undefined,
    asOrganization: requestContext.asOrganization as string | undefined,
    secChUa: requestContext.secChUa as string | undefined,
    forwarded: Boolean(input.ip),
    ...(verifiedBot ? {} : { precomputedListMatch: resolveClickBotListMatches(state, ua, ip, runtime) }),
  };
  state.botSourceBaseForAsync = botSourceBase;
  state.runtimeBotsForAsync = runtime.bots;
  const shadowEvidence = evaluateBotEvidence(
    { ...botSourceBase, ipReputationHosting: ipReputation?.ipClass === "hosting" },
    botEvidenceSettingsFrom(runtime.bots),
  );
  const botDecision = enforceBotDecision(
    isBaseClickBot(state, ua, ip, runtime),
    shadowEvidence,
    runtime.bots,
    env.BOT_ENFORCEMENT === "off",
  );
  if (botDecision.enforced) requestContext.bot_enforced = true;
  if (shadowEvidence.reasons.length) requestContext.bot_reason = shadowEvidence.reasons;
  requestContext.bot_score = shadowEvidence.score;
  return { isBot: botDecision.isBot };
}

function buildOptionalContextFields(
  normalizedInput: NormalizedClickInput,
  env: ClickRuntimeState["env"],
  availableText: (key: string) => string,
): Record<string, string> {
  const fields: Record<string, string> = {};
  const add = (k: string, v: string | undefined) => {
    if (v) fields[k] = v;
  };
  add("osVersion", availableText("os_version"));
  add("browserVersion", availableText("browser_version"));
  add("site", availableText("site"));
  add("externalId", normalizedInput.canonical.external_id);
  add("adCampaignId", normalizedInput.canonical.ad_campaign_id);
  add("creativeId", normalizedInput.canonical.creative_id);
  add("currency", normalizedInput.canonical.currency);
  add("workerVersion", env.CF_VERSION_METADATA?.id);
  return fields;
}

function buildCollectionPayload(
  state: ClickRuntimeState,
  normalizedInput: NormalizedClickInput,
  requestContext: ClickRequestContext,
  dims: ClickDimensions,
  ua: string,
  ipReputation: IpReputation | null,
): ClickCollectionPayload {
  const { env, input, header } = state;
  const requestUrl = input.url;
  const availableText = (key: string) => {
    const v = normalizedInput.values[key];
    return v?.state === "available" ? v.value : "";
  };
  const resolvedDeviceModel =
    typeof requestContext.deviceModel === "string" && requestContext.deviceModel
      ? requestContext.deviceModel
      : availableText("device_model");
  if (resolvedDeviceModel && !requestContext.deviceModel) requestContext.deviceModel = resolvedDeviceModel;
  const optionalFields = buildOptionalContextFields(normalizedInput, env, availableText);
  const searchEngineSource =
    requestUrl.searchParams.has("se") ||
    requestUrl.searchParams.has("search_engine") ||
    requestUrl.searchParams.has("se_referrer")
      ? "client_asserted"
      : "referrer";
  return {
    subIds: Array.from(
      { length: 10 },
      (_, i) => normalizedInput.canonical[`sub_id_${i + 1}` as keyof typeof normalizedInput.canonical] ?? "",
    ),
    requestContext,
    ipScore: ipReputation?.score ?? 0,
    context: {
      userAgent: ua.slice(0, 512),
      keyword: normalizedInput.canonical.keyword,
      searchEngine: dims.searchEngine,
      searchEngineSource,
      xRequestedWith: header("x-requested-with").slice(0, 256),
      clickContextStatus: "not_enabled",
      inboundUrl: requestUrl.toString().slice(0, 1024),
      ...optionalFields,
    },
  };
}

/**
 * Normalizes inbound request parameters, evaluates bot evidence, enriches `requestContext`,
 * and constructs the Analytics Engine projection payload.
 *
 * @param state Mutable per-request runtime state.
 * @param entryPayload Verified inbound token payload.
 * @param live Preloaded live campaign config if available.
 * @param entryCampaignCfg Entry campaign configuration.
 * @param runtime Loaded runtime settings.
 * @param dims Extracted UA/geo/referrer dimensions.
 * @param ip Client IP address.
 * @param ua Client User-Agent header.
 * @param ipReputation Resolved IP reputation if available.
 * @param ipClassForRules IP class exposed to flow rules if enforcement is enabled.
 * @param blockedRequestContext Privacy-filtered base request context.
 * @returns Normalized input, flow input, bot flag, cost, and AE collection payload.
 */
export async function buildRequestProjectionPhase(
  state: ClickRuntimeState,
  entryPayload: Ct3TokenPayload,
  live: LiveConfig,
  entryCampaignCfg: CampaignConfig | null,
  runtime: RuntimeSettings,
  dims: ClickDimensions,
  ip: string,
  ua: string,
  ipReputation: IpReputation | null,
  ipClassForRules: string | undefined,
  blockedRequestContext: ClickRequestContext,
): Promise<RequestProjectionResult> {
  const { env, c, input } = state;
  const requestUrl = input.url;
  const requestContext: ClickRequestContext = {
    ...blockedRequestContext,
    ...(ipReputation ? (ipReputationContext(ipReputation) as ClickRequestContext) : {}),
  };
  const { isBot } = evaluateProjectionBotSignals(state, runtime, requestContext, ip, ua, ipReputation);
  state.mark("pre-normalize");
  const normalizedInput = normalizeClickInput({
    url: requestUrl,
    headers: input.headers,
    cf: input.cf,
    ip: ip === "0.0.0.0" ? undefined : ip,
    isBot,
    campaignAliases: entryCampaignCfg?.inboundAliases,
    sourceAliases: live
      ? live.sourceAliases
      : await loadSourceInboundAliases(env.DOMAIN_CONFIG_CACHE, entryCampaignCfg?.defaultSourceId, env.DB),
    globalAliases: Object.fromEntries(
      INBOUND_PARAMETER_KEYS.map((key) => [key, (runtime.main.aliases as Record<string, string>)[key] ?? ""]),
    ),
    sourceFallback: normalizeSourceId(entryPayload.sourceId) || normalizeSourceId(entryCampaignCfg?.defaultSourceId),
  });
  if (normalizedInput.warnings.length)
    console.warn({ event: "click_input_unavailable", reasons: normalizedInput.warnings });
  const sourceId = normalizeSourceId(normalizedInput.canonical.source);
  const subId = normalizedInput.canonical.sub_id_1;
  const cfVm = env.CF_VERSION_METADATA;
  if (cfVm) {
    requestContext.v = cfVm.tag || cfVm.id.slice(0, 8);
    c.res.headers.set("x-cf-version", String(requestContext.v));
  }
  const requestValues = { ...normalizedInput.values, ...requestFilterValues(requestContext) };
  const flowInput: NormalizedClickInput =
    ipClassForRules && ipReputation
      ? {
          ...normalizedInput,
          values: {
            ...requestValues,
            ip_class: { state: "available" as const, value: ipReputation.ipClass },
            proxy: { state: "available" as const, value: String(ipReputation.proxy) },
          },
        }
      : { ...normalizedInput, values: requestValues };
  if (!input.ip) {
    const tlsLite = await tlsLiteV1(requestContext);
    if (tlsLite) requestContext.tls_lite = tlsLite;
  }
  const collection = buildCollectionPayload(state, normalizedInput, requestContext, dims, ua, ipReputation);
  return {
    isBot,
    normalizedInput,
    flowInput,
    sourceId,
    subId,
    keyword: normalizedInput.canonical.keyword,
    clickCost: resolveClickCost(entryCampaignCfg, runtime, requestUrl, normalizedInput, { isBot }),
    requestContext,
    collection,
  };
}
