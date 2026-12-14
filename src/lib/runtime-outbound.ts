import type { CampaignConfig } from "./campaign-config";
import type { NormalizedClickInput } from "./click-input";
import type { CtaTokenPayload } from "./cta-token";
import { INBOUND_PARAMETER_KEYS } from "../../shared/flow-filters";
import { resolveAliasParam, type RuntimeSettings } from "./runtime-settings";
const PARAMETER_TOKEN_RE = /\{([a-z][a-z0-9_]*)\}/gi;
const RESERVED_OUTBOUND_PARAMS = new Set(["subid", "click_id", "token"]);

/** Preserve the number's round-trip digits without exponent notation in signed macros. */
export function decimalClickCost(cost: number): string {
  if (!Number.isFinite(cost) || cost < 0) throw new Error("Invalid click cost");
  const value = String(cost);
  const match = /^(\d+)(?:\.(\d+))?e([+-]?\d+)$/.exec(value);
  if (!match) return value;
  const digits = match[1] + (match[2] ?? "");
  const point = match[1].length + Number(match[3]);
  if (point <= 0) return `0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return digits + "0".repeat(point - digits.length);
  return `${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** 自动前向的入站参数键（cost/source/sub_id_1/keyword 已由显式槽位表达，不重复）。 */
const AUTO_FORWARD_KEYS = INBOUND_PARAMETER_KEYS.filter(
  (key) => key !== "cost" && key !== "source" && key !== "sub_id_1" && key !== "keyword",
);

/** 出站宏基值：显式槽位 + 自动前向入站参数（canonical 优先，缺省回退别名解析）。 */
function baseOutboundValues(input: {
  requestUrl: URL;
  runtime: RuntimeSettings;
  clickToken: string;
  referrer: string;
  sourceId: string;
  subId: string;
  keyword: string;
  cost: number;
  normalized?: NormalizedClickInput;
}): Record<string, string> {
  const values: Record<string, string> = {
    subid: input.clickToken,
    click_id: input.clickToken,
    referrer: input.referrer,
    source: input.sourceId,
    sub_id_1: input.subId,
    keyword: input.keyword,
    title: input.keyword,
    cost: String(input.cost),
  };
  for (const key of AUTO_FORWARD_KEYS) {
    values[key] = input.normalized?.canonical[key] ?? resolveAliasParam(input.requestUrl, input.runtime, key);
  }
  return values;
}

/** 参数行展开（宏解析）；签名（signed）与明文（runtime）两版共用同一展开规则。 */
function expandParameterRows(
  campaign: CampaignConfig,
  resolve: (key: string, token: string) => string,
): Record<string, string> {
  const params: Record<string, string> = {};
  for (const row of campaign.parameters ?? []) {
    const name = row.name.trim();
    if (!name || name.length > 100 || RESERVED_OUTBOUND_PARAMS.has(name.toLowerCase())) continue;
    PARAMETER_TOKEN_RE.lastIndex = 0;
    const value = row.value.replace(PARAMETER_TOKEN_RE, (token, key: string) => resolve(key.toLowerCase(), token));
    params[name] = value.slice(0, 2048);
  }
  return params;
}

function appendSeReferrer(params: Record<string, string>, campaign: CampaignConfig, referrer: string): void {
  if (campaign.sendSeReferrer && referrer) params.se_referrer = referrer;
}

function appendKeywordParam(params: Record<string, string>, campaign: CampaignConfig, keyword: string): void {
  if (campaign.useTitleAsKeyword && keyword) params.keyword = keyword;
}

/** 查询参数转发：放弃保留名/超长/已占用，最多 50 个前向参数。 */
function appendForwardedQueryParams(params: Record<string, string>, requestUrl: URL): void {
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
  const values = baseOutboundValues({
    requestUrl,
    runtime,
    clickToken,
    referrer,
    sourceId,
    subId,
    keyword,
    cost,
    normalized: input,
  });
  const params = expandParameterRows(campaign, (key, token) => values[key] ?? token);
  appendSeReferrer(params, campaign, referrer);
  appendKeywordParam(params, campaign, keyword);
  if (campaign.sendQueryParams) appendForwardedQueryParams(params, requestUrl);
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
  const params = expandParameterRows(campaign, (key, token) =>
    Object.hasOwn(values, key) ? (values[key as keyof typeof values] ?? token) : token,
  );
  if (campaign.useTitleAsKeyword && macros.keyword) params.keyword = macros.keyword;
  return params;
}
