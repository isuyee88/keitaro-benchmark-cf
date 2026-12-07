import { CLICK_COLUMNS, type ClickRow } from "./clicks";
import { CONVERSION_COLUMNS, originalClick, type ConversionRow } from "./conversions";
import type { LogColumn } from "./log-columns";
import { PRIVACY_DISABLED_REASON } from "../../../src/lib/conversion-context-view";

export interface LogDetailField {
  key: string;
  label: string;
  value: string;
  state: "available" | "empty" | "not_collected" | "unavailable";
}

const DETAIL_GROUPS = [
  {
    key: "ids",
    label: "IDs",
    keys: [
      "clickId",
      "conversionId",
      "visitorCode",
      "campaignId",
      "flowId",
      "landingId",
      "offerId",
      "sourceId",
      "campaignEntityId",
      "flowEntityId",
      "campaignGroupId",
      "offerGroupId",
      "landingGroupId",
      "landingPageId",
      "offerEntityId",
      "affiliateNetworkId",
      "trafficSourceId",
      "adCampaignId",
      "creativeId",
      "externalId",
      "domainGroupId",
    ],
  },
  {
    key: "data",
    label: "Data",
    keys: [
      "eventType",
      "inboundUrl",
      "httpStatus",
      "secFetchMode",
      "secFetchDest",
      "secFetchSite",
      "campaignName",
      "campaignGroup",
      "landingGroup",
      "offerGroup",
      "flowName",
      "site",
      "domain",
      "domainGroup",
      "referrer",
      "searchEngine",
      "keyword",
      "workerVersion",
      "status",
      "statusRaw",
      "contextState",
    ],
  },
  {
    key: "device",
    label: "Device",
    keys: [
      "device",
      "deviceModel",
      "os",
      "operatingSystem",
      "osVersion",
      "browser",
      "browserName",
      "browserLogo",
      "browserVersion",
      "language",
      "userAgent",
    ],
  },
  {
    key: "geo",
    label: "GEO",
    keys: ["country", "countryName", "isEuCountry", "state", "city", "timezone", "continent", "postalCode"],
  },
  {
    key: "connection",
    label: "Connection & IP",
    keys: [
      "ip",
      "ipSource",
      "cfRay",
      "mobileOperator",
      "isp",
      "asn",
      "asOrganization",
      "colo",
      "httpProtocol",
      "tlsVersion",
      "tlsCipher",
      "clientTcpRtt",
      "clientQuicRtt",
      "edgeDeliveryRate",
      "requestedWith",
    ],
  },
  { key: "parameters", label: "Parameters", keys: Array.from({ length: 10 }, (_, index) => "subId" + (index + 1)) },
  { key: "finance", label: "Finance", keys: ["revenue", "payout", "cost", "currency"] },
  {
    key: "calendar",
    label: "Calendar",
    keys: ["ts", "createdAt", "clickDatetime", "contextCapturedAt", "year", "month", "day", "hour"],
  },
  {
    key: "metrics",
    label: "Metrics",
    keys: ["isBot", "botScore", "ipClass", "ipScore", "isUnique", "unique", "attributed", "workerMs"],
  },
] as const;

/** Group only the explicit display fields; unknown future fields remain visible. */
export function groupLogDetails(fields: readonly LogDetailField[]) {
  const known = new Set<string>(DETAIL_GROUPS.flatMap((group) => [...group.keys]));
  return [
    ...DETAIL_GROUPS.map((group) => ({
      key: group.key,
      label: group.label,
      fields: fields.filter((field) => (group.keys as readonly string[]).includes(field.key)),
    })),
    { key: "other", label: "Other details", fields: fields.filter((field) => !known.has(field.key)) },
  ].filter((group) => group.fields.length > 0);
}

// These fields belong to the event itself, not its original visitor context.
const EVENT_KEYS = new Set([
  "clickId",
  "ts",
  "campaignId",
  "flowId",
  "landingId",
  "offerId",
  "sourceId",
  "isUnique",
  "cost",
  "eventType",
  "landingPageId",
  "offerEntityId",
  "trafficSourceId",
  "year",
  "month",
  "day",
  "hour",
]);
const VISITOR_KEYS = new Set([
  ...CLICK_COLUMNS.filter((column) => !EVENT_KEYS.has(column.key)).map((column) => column.key),
  "contextCapturedAt",
]);

const dashKeys = (values: Record<string, unknown>) =>
  Object.keys(values).filter((key) => typeof values[key] === "string" && values[key].trim() === "—");

/** Preserve literal placeholder-looking data only when the reader's source actually contains it. */
function clickLiteralDashes(row: ClickRow): string[] {
  const network = row.requestContext ?? {};
  const client = row.context ?? {};
  const subIds = row.subIds ?? (Array.isArray(client.subIds) ? client.subIds : []);
  const networkKeys = [
    "ip",
    "city",
    "deviceModel",
    "asn",
    "asOrganization",
    "colo",
    "timezone",
    "continent",
    "postalCode",
    "httpProtocol",
    "tlsVersion",
    "tlsCipher",
    "clientTcpRtt",
    "clientQuicRtt",
    "edgeDeliveryRate",
    "secFetchMode",
    "secFetchDest",
    "secFetchSite",
    "cfRay",
    "ipSource",
    "ip_class",
    "ip_score",
    "bot_score",
  ];
  return dashKeys({
    ...row,
    ...Object.fromEntries(networkKeys.map((key) => [key, network[key]])),
    ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => ["subId" + (i + 1), subIds[i]])),
    ipClass: network.ip_class,
    ipScore: network.ip_score,
    botScore: row.botScore ?? network.bot_score,
    creativeId: client.creativeId,
    currency: client.currency,
    workerVersion: client.workerVersion,
    secFetchMode: row.outboundAction ?? client.outboundAction ?? network.secFetchMode,
    secFetchDest: client.offerUrl ?? network.secFetchDest,
    secFetchSite: client.destinationUrl ?? network.secFetchSite,
    state: network.region,
    language: network.acceptLanguage,
    requestedWith: client.xRequestedWith ?? network.xRequestedWith,
    searchEngine: client.searchEngine ?? network.searchEngine,
    keyword: client.keyword ?? network.keyword,
    userAgent: client.userAgent ?? network.userAgent,
    landingPageId: row.landingId,
    offerEntityId: row.offerId,
    trafficSourceId: row.sourceId,
    countryName: row.country,
    operatingSystem: row.os,
    browserLogo: row.browser,
  });
}

/** Explicit readers are the only display surface; never serialize a raw row or context. */
export function buildLogDetails<Row>(
  columns: ReadonlyArray<LogColumn<Row>>,
  row: Row,
  unavailable: ReadonlySet<string> = new Set(),
  literalDashes: ReadonlySet<string> = new Set(),
  notCollected: ReadonlySet<string> = new Set(),
  notCollectedLabel = "Not collected",
): LogDetailField[] {
  return columns.map((column) => {
    const identity = { key: column.key, label: column.label };
    if (column.missing) return { ...identity, value: "Not collected", state: "not_collected" };
    if (notCollected.has(column.key)) return { ...identity, value: notCollectedLabel, state: "not_collected" };
    if (unavailable.has(column.key)) return { ...identity, value: "Unavailable", state: "unavailable" };
    const raw = column.value(row);
    const value = raw == null || (typeof raw === "number" && !Number.isFinite(raw)) ? "" : String(raw).trim();
    return !value || (value === "—" && !literalDashes.has(column.key))
      ? { ...identity, value: "No value", state: "empty" }
      : { ...identity, value, state: "available" };
  });
}

export const clickDetails = (row: ClickRow) =>
  buildLogDetails(CLICK_COLUMNS, row, new Set(), new Set(clickLiteralDashes(row)));
export const conversionDetails = (row: ConversionRow) => {
  // #281 隐私开关：采集被关闭时，缺失的访客字段属「未采集（privacy）」，而非「不可用」的终态。
  const privacyDescoped = row.contextState !== "captured" && row.contextStateReason === PRIVACY_DISABLED_REASON;
  // captured 或隐私未采集：访客字段不在「不可用」集合；仅非 captured 且非隐私时才归「不可用」。
  const unavailable = !privacyDescoped && row.contextState !== "captured" ? VISITOR_KEYS : new Set<string>();
  return buildLogDetails(
    CONVERSION_COLUMNS,
    row,
    unavailable,
    new Set([
      ...dashKeys({ ...row, status: row.conversionType || row.status }),
      ...clickLiteralDashes(originalClick(row)),
    ]),
    privacyDescoped ? VISITOR_KEYS : new Set<string>(),
    privacyDescoped ? "Collection disabled (privacy)" : undefined,
  );
};
