import type { CampaignConfig } from "./campaign-config";
import type { NormalizedClickInput } from "./click-input";
import type { CtaTokenPayload } from "./cta-token";
import { INBOUND_PARAMETER_KEYS } from "../../shared/flow-filters";
import { resolveAliasParam, type RuntimeSettings } from "./runtime-settings";
const PARAMETER_TOKEN_RE = /\{([a-z][a-z0-9_]*)\}/gi;
const RESERVED_OUTBOUND_PARAMS = new Set(["subid", "click_id", "token"]);

export function campaignOutboundParams(
  campaign: CampaignConfig | null,
  requestUrl: URL,
  runtime: RuntimeSettings,
  clickToken: string,
  referrer: string,
  sourceId: string,
  subId: string,
  keyword: string,
  cost: number,
  input?: NormalizedClickInput,
): Record<string, string> {
  if (!campaign) return {};
  const values: Record<string, string> = {
    subid: clickToken,
    click_id: clickToken,
    referrer,
    source: sourceId,
    sub_id_1: subId,
    keyword,
    title: keyword,
    cost: String(cost),
  };
  for (const key of INBOUND_PARAMETER_KEYS) {
    if (key !== "cost" && key !== "source" && key !== "sub_id_1" && key !== "keyword")
      values[key] = input?.canonical[key] ?? resolveAliasParam(requestUrl, runtime, key);
  }

  const params: Record<string, string> = {};
  for (const row of campaign.parameters ?? []) {
    const name = row.name.trim();
    if (!name || name.length > 100 || RESERVED_OUTBOUND_PARAMS.has(name.toLowerCase())) continue;
    PARAMETER_TOKEN_RE.lastIndex = 0;
    const value = row.value.replace(PARAMETER_TOKEN_RE, (token, key: string) => values[key.toLowerCase()] ?? token);
    params[name] = value.slice(0, 2048);
  }
  if (campaign.sendSeReferrer && referrer) params.se_referrer = referrer;
  if (campaign.useTitleAsKeyword && keyword) params.keyword = keyword;
  if (campaign.sendQueryParams) {
    for (const [name, value] of requestUrl.searchParams) {
      if (Object.keys(params).length >= 50) break;
      if (
        name.length > 100 ||
        RESERVED_OUTBOUND_PARAMS.has(name.toLowerCase()) ||
        name.toLowerCase() === "q_params" ||
        name in params
      )
        continue;
      params[name] = value.slice(0, 2048);
    }
  }
  return params;
}

/** Continuations expand only signed normalized macros; raw CTA query/referrer are never forwarded. */
export function campaignSignedOutboundParams(
  campaign: CampaignConfig | null,
  clickToken: string,
  macros: Readonly<CtaTokenPayload["macros"]>,
): Record<string, string> {
  if (!campaign) return {};
  const values = { ...macros, subid: clickToken, click_id: clickToken, title: macros.keyword };
  const params: Record<string, string> = {};
  for (const row of campaign.parameters ?? []) {
    const name = row.name.trim();
    if (!name || name.length > 100 || RESERVED_OUTBOUND_PARAMS.has(name.toLowerCase())) continue;
    PARAMETER_TOKEN_RE.lastIndex = 0;
    params[name] = row.value
      .replace(PARAMETER_TOKEN_RE, (token, key: string) =>
        Object.hasOwn(values, key.toLowerCase()) ? (values[key.toLowerCase() as keyof typeof values] ?? token) : token,
      )
      .slice(0, 2048);
  }
  if (campaign.useTitleAsKeyword && macros.keyword) params.keyword = macros.keyword;
  return params;
}
