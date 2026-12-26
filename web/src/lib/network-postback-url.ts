/**
 * @module web/src/lib/network-postback-url
 * Builds a single ready-to-paste S2S Postback URL for a Network by combining the
 * network's Postback Key, global parameter aliases, and the selected NetworkTemplate's
 * native macro syntax (e.g. PartnerBoost `[[uid]]` / `[[sale_comm]]`).
 */
import type { NetworkTemplate, PostbackAliases } from "./settings";

export interface NetworkMacroChip {
  param: string;
  token: string;
  label: string;
}

export interface BuiltNetworkPostbackUrl {
  url: string;
  usesTemplateMacros: boolean;
  templateName: string | null;
  setupHint: string | null;
}

const NETWORK_SETUP_HINTS: Record<string, string> = {
  partnerboost:
    "PartnerBoost 支持 GET/POST（默认 POST）；建议在后台勾选 Pending / Approved / Rejected 状态以支持自动对账与拒单扣回。",
  impact: "Impact 建议在 Event Notification 中同时勾选 Pending / Approved / Reversed，确保退款扣回同步入账。",
};

const TEMPLATE_EXTRA_MACROS: Record<string, readonly NetworkMacroChip[]> = {
  partnerboost: [
    { param: "sale_amount", token: "[[sale_amount]]", label: "Sale Amount" },
    { param: "merchant_name", token: "[[merchant_name]]", label: "Merchant" },
    { param: "order_time", token: "[[order_time]]", label: "Order Time" },
    { param: "mcid", token: "[[mcid]]", label: "Merchant ID" },
    { param: "prod_id", token: "[[prod_id]]", label: "Product ID" },
  ],
};

function aliasParam(names: string[] | undefined, fallback: string): string {
  return encodeURIComponent(names?.[0] ?? fallback);
}

function pickToken(raw: string | null | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  return trimmed ? trimmed : fallback;
}

function hasTemplateMacros(holder: NetworkTemplate["postbackHolder"] | undefined): boolean {
  if (!holder) return false;
  return Boolean(holder.clid || holder.payout || holder.txid || holder.status);
}

const CORE_MAPPINGS: ReadonlyArray<{
  aliasKey: keyof PostbackAliases;
  fallbackParam: string;
  holderKey: "clid" | "txid" | "status" | "payout";
  fallbackToken: string;
}> = [
  { aliasKey: "subid", fallbackParam: "subid", holderKey: "clid", fallbackToken: "{click_id}" },
  { aliasKey: "tid", fallbackParam: "transaction_id", holderKey: "txid", fallbackToken: "{transaction_id}" },
  { aliasKey: "status", fallbackParam: "status", holderKey: "status", fallbackToken: "{status}" },
  { aliasKey: "payout", fallbackParam: "payout", holderKey: "payout", fallbackToken: "{payout}" },
];

function buildCoreQueryParams(
  key: string,
  aliases: PostbackAliases | undefined,
  holder: NetworkTemplate["postbackHolder"] | undefined,
  usesTemplate: boolean,
): string[] {
  const core: string[] = key ? [`key=${encodeURIComponent(key)}`] : [];
  for (const m of CORE_MAPPINGS) {
    const param = aliasParam(aliases?.[m.aliasKey], m.fallbackParam);
    const token = pickToken(holder?.[m.holderKey], m.fallbackToken);
    core.push(`${param}=${token}`);
  }
  const currencyToken = holder?.currency?.trim();
  if (currencyToken) core.push(`currency=${currencyToken}`);
  else if (!usesTemplate) core.push(`${aliasParam(aliases?.date, "date")}={date}`);
  const eventToken = holder?.event?.trim();
  if (eventToken) core.push(`event=${eventToken}`);
  return core;
}

/**
 * Returns optional network-specific macro chips for the selected template (e.g. PartnerBoost `[[sale_amount]]`).
 */
export function getNetworkTemplateExtraMacros(templateId: string | undefined): readonly NetworkMacroChip[] {
  const id = (templateId ?? "").trim().toLowerCase();
  return TEMPLATE_EXTRA_MACROS[id] ?? [];
}

/**
 * Builds the canonical S2S Postback URL for a Network, applying the selected template's native
 * macro tokens when present and falling back to generic tracker tokens otherwise.
 */
export function buildNetworkPostbackUrl(params: {
  origin: string;
  key: string;
  aliases: PostbackAliases | undefined;
  template?: NetworkTemplate;
  extra: string[];
}): BuiltNetworkPostbackUrl {
  const { origin, key, aliases, template, extra } = params;
  const holder = template?.postbackHolder;
  const usesTemplate = hasTemplateMacros(holder);
  const core = buildCoreQueryParams(key, aliases, holder, usesTemplate);
  const templateKey = (template?.id ?? "").trim().toLowerCase();

  return {
    url: `${origin}/api/postback?${[...core, ...extra].join("&")}`,
    usesTemplateMacros: usesTemplate,
    templateName: usesTemplate ? template?.name || template?.id || null : null,
    setupHint: NETWORK_SETUP_HINTS[templateKey] ?? null,
  };
}
