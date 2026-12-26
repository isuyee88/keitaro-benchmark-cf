/**
 * campaign-auto-name.ts —— Campaign 自动命名纯函数。
 * 当用户未手动输入 Campaign 名称时，依据已选的流量源名称、默认 Offer 名称（与可选地区/分组）
 * 自动拼出可读且不超长的 Campaign 名称（如 `Trillion - US Loan Offer`）。
 */

import { formatGeoPrefix } from "../../../shared/entity-naming";

export interface CampaignAutoNameInput {
  sourceName?: string | null;
  offerName?: string | null;
  groupName?: string | null;
  countries?: readonly string[] | string | null;
  flowNames?: readonly (string | null | undefined)[];
}

function cleanPart(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/\s+/g, " ");
}

export function buildAutoCampaignName(input: CampaignAutoNameInput): string {
  const parts: string[] = [];
  const geo = formatGeoPrefix(input.countries);
  const source = cleanPart(input.sourceName);
  const offer = cleanPart(input.offerName);
  const group = cleanPart(input.groupName);
  const firstFlow = (input.flowNames ?? []).map(cleanPart).find(Boolean) ?? "";

  if (geo && !offer.toUpperCase().startsWith(`[${geo}]`) && !offer.toUpperCase().startsWith(`${geo} `)) {
    parts.push(`[${geo}]`);
  }
  if (source) parts.push(source);
  if (offer) parts.push(offer);
  else if (firstFlow) parts.push(firstFlow);
  if (parts.length === 0 && group) parts.push(group);

  if (parts.length === 0) return "";
  return parts.join(" - ").slice(0, 180);
}
