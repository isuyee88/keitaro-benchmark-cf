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
    "httpProtocol",
    "tlsVersion",
    "tlsCipher",
    "clientTcpRtt",
    "clientQuicRtt",
    "edgeDeliveryRate",
  ];
  return dashKeys({
    ...row,
    ...Object.fromEntries(networkKeys.map((key) => [key, network[key]])),
    ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => ["subId" + (i + 1), subIds[i]])),
    state: network.region,
    botVerdict: network.bot_verdict,
    botClass: network.bot_class,
    tlsStack: network.tls_stack,
    quic: network.quic,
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
