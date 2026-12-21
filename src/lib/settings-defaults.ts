/**
 * @module lib/settings-defaults
 * Zero-dependency hot-path settings types, defaults, and pure helpers extracted from `src/lib/settings.ts` (BUNDLE-2b).
 * Keeps Worker A click/postback/CTA/landing hot paths completely free of `zod`.
 */
import { SUB_ID_COUNT } from "../../shared/inbound-parameters";
import { DEFAULT_IP_REPUTATION_SETTINGS, type IpReputationSettings } from "../../shared/ip-reputation";
import type { MiddlewareRoutingRule } from "../../shared/middleware-routing";

export const COMMON_ALIAS_KEYS = [
  "keyword",
  "cost",
  "currency",
  "external_id",
  "creative_id",
  "ad_campaign_id",
  "source",
] as const;

export const ACTIVE_SUB_ALIAS_KEYS = Array.from(
  { length: SUB_ID_COUNT },
  (_, i) => `sub_id_${i + 1}`,
) as ReadonlyArray<`sub_id_${number}`>;

export const ACTIVE_ALIAS_KEYS = [...COMMON_ALIAS_KEYS, ...ACTIVE_SUB_ALIAS_KEYS] as const;
export const ALIAS_KEYS = ACTIVE_ALIAS_KEYS;

export type AliasKey = (typeof ALIAS_KEYS)[number];
export type ActiveAliasKey = (typeof ACTIVE_ALIAS_KEYS)[number];

export const DEFAULT_ALIAS_VALUES: Readonly<Record<AliasKey, string>> = Object.freeze({
  ...(Object.fromEntries(ALIAS_KEYS.map((k) => [k, ""])) as Record<AliasKey, string>),
  keyword: "keyword, utm_term, utm_kwd",
  source: "source, utm_source",
});

/**
 * 归一化别名列表为规范形式：NFKC 折叠全角（`，`→`,`、`ｓｕｂ`→`sub`）、
 * 统一分隔符为 `", "`、去空去重。
 */
export function normalizeAliasList(value: string): string {
  const tokens = value
    .normalize("NFKC")
    .split(/[,;\n\r]+|、/)
    .map((token) => token.trim())
    .filter(Boolean);
  return [...new Set(tokens)].join(", ");
}

export const IP_MODES = ["full", "truncate", "hash", "none"] as const;
export type IpMode = (typeof IP_MODES)[number];

export const CONSENT_MODES = ["off", "record", "enforce"] as const;
export type ConsentMode = (typeof CONSENT_MODES)[number];

export const DEFAULT_ALLOW_COLLECTING_DATA = true;
export const DEFAULT_TRACKING_COOKIES = true;
export const DEFAULT_ARCHIVE_RETENTION_DAYS = 60;

export interface PrivacySettings {
  allowCollectingData: boolean;
  ipMode?: IpMode;
  consentMode?: ConsentMode;
  honorGpc?: boolean;
}

export interface MainSettings {
  landingPath: string;
  currency: string;
  moneyDecimals: number;
  s2sTimeoutSeconds: number;
  attributionWindowMinutes: number;
  autosave: boolean;
  adminByIp: boolean;
  trackingCookies: boolean;
  phpLandings: boolean;
  ignorePrefetch: boolean;
  reportTimezone: string;
  redirectionMiddlewareUrl: string;
  middlewareAllowedHosts: string;
  middlewareRoutingRules: MiddlewareRoutingRule[];
  aliases: Record<string, unknown>;
}

export interface BotUaRule {
  id: string;
  pattern: string;
  match: "exact" | "prefix" | "contains";
  enabled: boolean;
  category: string;
  source: string;
  comment: string;
}

export interface BotSettings {
  enableUserAgentList: boolean;
  enableIpList: boolean;
  emptyUaAsBot: boolean;
  skipBotCost: boolean;
  extraIpList: string;
  extraSignatures: string;
  uaRules: BotUaRule[];
  enableDatacenterAsnList: boolean;
  customAsnList: string;
  enableTrustedBotList: boolean;
  trustedAsnList: string;
  trustedIpList: string;
  evidenceMode: "shadow" | "enforce";
  evidenceThreshold: number;
}

export interface SystemSettings {
  auditLogRetentionDays: number;
  lpTokenMinutes: number;
  archiveRetentionDays: number;
  reportDisplay: "tree" | "table";
  reportConversionDate: "click" | "conversion";
  statsEnabled: boolean;
  statsRetentionDays: number;
  postbackQueueDelaySeconds: number;
  s2sRetryBaseSeconds: number;
  reportCacheTtlSeconds: number;
  statsCacheTtlSeconds: number;
  backfillIntervalMinutes: number;
}

export interface PostbackAliases {
  subid: string[];
  status: string[];
  payout: string[];
  tid: string[];
  date: string[];
}

export interface ConversionType {
  id: string;
  name: string;
  values: string[];
  includeInConversions: boolean;
  includeInRevenue: boolean;
  sendPostback: boolean;
  offerCapacity?: "increase" | "decrease" | "ignore";
  nextStatuses: string[];
  trackingSnippet?: string;
}

export interface ConversionTypes {
  items: ConversionType[];
}

export interface RuntimeCustomMetric {
  id: string;
  name: string;
  formula: string;
  format: "number" | "money" | "percent";
  decimals: number;
  highlighting: Array<{ op: "<" | "<=" | ">" | ">="; threshold: number; tone: "neg" | "pos" }>;
}

export const DEFAULT_POSTBACK_ALIASES: Readonly<PostbackAliases> = Object.freeze({
  subid: ["subid", "trackID", "subaccount", "aff_sub", "clickid", "subId"],
  status: ["type"],
  payout: [
    "revenue",
    "profit",
    "summ_approved",
    "payment",
    "amount",
    "order_sum",
    "order_amount",
    "affiliateCommission",
    "value",
  ],
  tid: ["tid", "transaction_id", "txid", "trans_id", "receipt"],
  date: ["date", "created_at", "conversion_date", "datetime", "timestamp"],
});

export const DEFAULT_CONVERSION_TYPES: readonly ConversionType[] = Object.freeze([
  {
    id: "sale",
    name: "Sale",
    values: ["sale", "approved", "1", "done", "confirm"],
    includeInConversions: true,
    includeInRevenue: true,
    sendPostback: false,
    nextStatuses: ["lead", "rejected"],
  },
  {
    id: "lead",
    name: "Lead",
    values: ["lead"],
    includeInConversions: true,
    includeInRevenue: true,
    sendPostback: false,
    nextStatuses: ["sale", "rejected"],
  },
  {
    id: "rejected",
    name: "Rejected",
    values: ["rejected", "failure", "reject", "cancelled"],
    includeInConversions: true,
    includeInRevenue: true,
    sendPostback: false,
    nextStatuses: ["sale"],
  },
  {
    id: "trash",
    name: "Trash",
    values: ["trash"],
    includeInConversions: true,
    includeInRevenue: true,
    sendPostback: false,
    nextStatuses: [],
  },
  {
    id: "registration",
    name: "Registration",
    values: ["reg", "registration"],
    includeInConversions: true,
    includeInRevenue: true,
    sendPostback: false,
    nextStatuses: ["lead", "sale"],
  },
  {
    id: "deposit",
    name: "Deposit",
    values: ["dep", "deposit"],
    includeInConversions: true,
    includeInRevenue: true,
    sendPostback: false,
    nextStatuses: [],
  },
  {
    id: "rebill",
    name: "Rebill",
    values: ["rebill", "recurring", "renewal"],
    includeInConversions: true,
    includeInRevenue: true,
    sendPostback: false,
    nextStatuses: [],
  },
]);

export function defaultMainSettings(): MainSettings {
  return {
    landingPath: "lander",
    currency: "USD",
    moneyDecimals: 2,
    s2sTimeoutSeconds: 5,
    attributionWindowMinutes: 10080,
    autosave: false,
    adminByIp: true,
    trackingCookies: DEFAULT_TRACKING_COOKIES,
    phpLandings: true,
    ignorePrefetch: true,
    reportTimezone: "Asia/Shanghai",
    redirectionMiddlewareUrl: "",
    middlewareAllowedHosts: "",
    middlewareRoutingRules: [],
    aliases: { ...DEFAULT_ALIAS_VALUES },
  };
}

export function defaultBotSettings(): BotSettings {
  return {
    enableUserAgentList: true,
    enableIpList: true,
    emptyUaAsBot: false,
    skipBotCost: false,
    extraIpList: "",
    extraSignatures: "",
    uaRules: [],
    enableDatacenterAsnList: false,
    customAsnList: "",
    enableTrustedBotList: false,
    trustedAsnList: "",
    trustedIpList: "",
    evidenceMode: "shadow",
    evidenceThreshold: 70,
  };
}

export function defaultIpReputationSettings(): IpReputationSettings {
  return {
    enabled: DEFAULT_IP_REPUTATION_SETTINGS.enabled,
    proxyClasses: [...DEFAULT_IP_REPUTATION_SETTINGS.proxyClasses],
    useTrustedLists: DEFAULT_IP_REPUTATION_SETTINGS.useTrustedLists,
    observeOnly: DEFAULT_IP_REPUTATION_SETTINGS.observeOnly,
  };
}

export function defaultSystemSettings(): SystemSettings {
  return {
    auditLogRetentionDays: 7,
    lpTokenMinutes: 1440,
    archiveRetentionDays: DEFAULT_ARCHIVE_RETENTION_DAYS,
    reportDisplay: "tree",
    reportConversionDate: "click",
    statsEnabled: true,
    statsRetentionDays: 256,
    postbackQueueDelaySeconds: 10,
    s2sRetryBaseSeconds: 15,
    reportCacheTtlSeconds: 120,
    statsCacheTtlSeconds: 60,
    backfillIntervalMinutes: 5,
  };
}

export function defaultPrivacySettings(): PrivacySettings {
  return {
    allowCollectingData: DEFAULT_ALLOW_COLLECTING_DATA,
    ipMode: "full",
    consentMode: "off",
    honorGpc: false,
  };
}

export function defaultPostbackAliases(): PostbackAliases {
  return {
    subid: [...DEFAULT_POSTBACK_ALIASES.subid],
    status: [...DEFAULT_POSTBACK_ALIASES.status],
    payout: [...DEFAULT_POSTBACK_ALIASES.payout],
    tid: [...DEFAULT_POSTBACK_ALIASES.tid],
    date: [...DEFAULT_POSTBACK_ALIASES.date],
  };
}

export function defaultConversionTypes(): ConversionType[] {
  return DEFAULT_CONVERSION_TYPES.map((item) => ({
    ...item,
    values: [...item.values],
    nextStatuses: [...item.nextStatuses],
  }));
}

/** #499 D08：Archive 保留天数的逐字段解释。 */
export function interpretArchiveRetentionDays(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  return null;
}

/** #499 D08：存量 system 行 → Archive 打开时的实际生效值。 */
export function effectiveArchiveRetentionDays(raw: string | undefined): number | null {
  if (raw === undefined) return DEFAULT_ARCHIVE_RETENTION_DAYS;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return interpretArchiveRetentionDays((parsed as { archiveRetentionDays?: unknown }).archiveRetentionDays);
  } catch {
    return null;
  }
}

/** postback 状态归一：命中某类型的 values（不区分大小写）→ 返回类型 id，否则原样保留。 */
export function normalizeConversionStatus(raw: string | undefined, items: ConversionType[]): string | undefined {
  if (raw === undefined || raw === null) return raw;
  const status = raw.trim();
  if (!status) return status;
  const lower = status.toLowerCase();
  for (const type of items) {
    if (type.values.some((v) => v.trim().toLowerCase() === lower)) return type.id;
  }
  return status;
}

/** #49 状态机流转判定（纯函数，postback 写库前调用）。 */
export function isLegalTransition(
  items: ConversionType[],
  oldType: string | null | undefined,
  newType: string,
): boolean {
  const old = oldType ? items.find((t) => t.id === oldType) : undefined;
  if (!old) return true;
  if (old.id === newType) return true;
  return old.nextStatuses.includes(newType);
}
