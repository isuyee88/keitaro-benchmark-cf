import { truncateUtf8, utf8Length } from "../../shared/click-field-registry";
import { headerNamesSummary } from "./header-order";
import { queryFlags } from "./query-flags";
export interface ProjectionOmission {
  field: string;
  reason: "oversize" | "serialization" | "not_projected";
}
export type ClickRequestContext = Record<
  string,
  string | number | boolean | readonly string[] | readonly number[] | ProjectionOmission[]
>;
export const REQUEST_CONTEXT_MAX_BYTES = 6144;

const CF_FIELDS = [
  "asn",
  "asOrganization",
  "colo",
  "country",
  "city",
  "continent",
  "timezone",
  "region",
  "regionCode",
  "metroCode",
  "httpProtocol",
  "clientAcceptEncoding",
  "requestPriority",
  "tlsVersion",
  "tlsCipher",
  "tlsClientCiphersSha1",
  "tlsClientExtensionsSha1",
  "tlsClientHelloLength",
  "clientTcpRtt",
  "clientQuicRtt",
  "verifiedBotCategory",
];
const HEADERS: Record<string, string> = {
  ip: "cf-connecting-ip",
  cfRay: "cf-ray",
  xRequestedWith: "x-requested-with",
  acceptLanguage: "accept-language",
  deviceModel: "sec-ch-ua-model",
  // Low-entropy Client Hints (sent by Chromium on HTTPS by default): UA consistency evidence.
  secChUa: "sec-ch-ua",
  secChUaPlatform: "sec-ch-ua-platform",
  secChUaMobile: "sec-ch-ua-mobile",
  secFetchSite: "sec-fetch-site",
  secFetchMode: "sec-fetch-mode",
  secFetchDest: "sec-fetch-dest",
  priorityHeader: "priority",
  accept: "accept",
};
export function extractClickRequestContext(
  request: { headers: Headers; cf?: unknown },
  url?: URL,
): ClickRequestContext {
  const cf = request.cf && typeof request.cf === "object" ? (request.cf as Record<string, unknown>) : {};
  const omissions: ProjectionOmission[] = [];
  const result: ClickRequestContext = { proj_version: "v3" };
  const setText = (key: string, value: string, maximum: number) => {
    if (utf8Length(value) <= maximum) result[key] = value;
    else omissions.push({ field: key, reason: "oversize" });
  };
  for (const [key, header] of Object.entries(HEADERS)) {
    const value = request.headers.get(header);
    if (value) setText(key, key === "deviceModel" ? value.replace(/^"|"$/g, "") : value, key === "ip" ? 128 : 256);
  }

  for (const key of CF_FIELDS) {
    const value = cf[key];
    if (typeof value === "string" && value) setText(key, value, 256);
    else if (typeof value === "number" && Number.isFinite(value)) result[key] = key === "asn" ? String(value) : value;
    else if (typeof value === "boolean") result[key] = value;
  }
  if (typeof cf.isEUCountry === "boolean") result.isEuCountry = cf.isEUCountry;
  const edge = cf.edgeL4 as Record<string, unknown> | undefined;
  if (edge && typeof edge.deliveryRate === "number" && Number.isFinite(edge.deliveryRate))
    result.edgeDeliveryRate = edge.deliveryRate;
  const bot = cf.botManagement as Record<string, unknown> | undefined;
  for (const key of ["score", "verifiedBot", "staticResource", "ja3Hash", "ja4", "corpProxy"] as const) {
    const value = bot?.[key];
    if (typeof value === "string") setText(key, value, 256);
    else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) result[key] = value;
  }
  const detectionIds = bot?.detectionIds;
  if (Array.isArray(detectionIds)) {
    // 有界数字数组（≤32）：防数组放大；非数字/非有限值剔除。
    result.detectionIds = detectionIds
      .slice(0, 32)
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  }

  const headerSummary = headerNamesSummary(cf.requestHeaderNames);
  result.header_count = headerSummary.count;
  result.has_sec_fetch = headerSummary.hasSecFetch;
  result.has_priority_header = headerSummary.hasPriorityHeader;
  result.header_order_hash = headerSummary.orderHash;

  const qf = queryFlags(url);
  result.has_ad_click_id = qf.hasAdClickId;
  result.has_utm = qf.hasUtm;
  result.param_count = qf.paramCount;

  const projectedCf = new Set([...CF_FIELDS, "isEUCountry", "edgeL4", "botManagement", "requestHeaderNames"]);
  for (const key of Object.keys(cf))
    if (!projectedCf.has(key)) omissions.push({ field: `cf.${truncateUtf8(key, 64)}`, reason: "not_projected" });
  if (omissions.length) result.projectionOmissions = omissions;
  // AE is a bounded projection. Restricted handshake/certificate material has no raw archive in this release.
  return result;
}

// 序列化时把 bot/网络关键字段提前，geo/低价值字段靠后。boundedJson 超限时从尾部丢弃，
// 因此预算紧张时先丢 geo，保住 bot 判定字段（M1 字段契约，供后续任务消费）。
const BOT_FIRST_KEYS = [
  "bot_verdict",
  "bot_class",
  "bot_evidence",
  "bot_score",
  "tls_stack",
  "tls_lite",
  "quic",
  "ua_tls_mismatch",
  "proj_version",
  "httpProtocol",
  "tlsVersion",
  "tlsCipher",
  "tlsClientHelloLength",
  "clientTcpRtt",
  "clientQuicRtt",
  "tlsClientCiphersSha1",
  "tlsClientExtensionsSha1",
  "header_count",
  "has_sec_fetch",
  "has_priority_header",
  "header_order_hash",
  "secFetchSite",
  "secFetchMode",
  "secFetchDest",
  "priorityHeader",
  "accept",
  "acceptLanguage",
  "secChUa",
  "secChUaPlatform",
  "secChUaMobile",
  "has_ad_click_id",
  "has_utm",
  "param_count",
  "corpProxy",
  "detectionIds",
  "ja3Hash",
  "ja4",
  "score",
  "verifiedBot",
  "staticResource",
  "verifiedBotCategory",
  "ip",
  "cfRay",
] as const;

function reorderBotFirst(context: ClickRequestContext): Record<string, unknown> {
  const ordered: Record<string, unknown> = {};
  for (const key of BOT_FIRST_KEYS) {
    if (Object.prototype.hasOwnProperty.call(context, key)) ordered[key] = context[key];
  }
  for (const [key, value] of Object.entries(context)) {
    if (!Object.prototype.hasOwnProperty.call(ordered, key)) ordered[key] = value;
  }
  return ordered;
}
export function serializeClickRequestContext(context: ClickRequestContext): string {
  return boundedJson(reorderBotFirst(context), REQUEST_CONTEXT_MAX_BYTES);
}
export function boundedJson(context: Record<string, unknown>, maximum: number): string {
  let selected: Record<string, unknown> = {};
  const omitted: ProjectionOmission[] = Array.isArray(context.projectionOmissions)
    ? [...context.projectionOmissions]
    : [];
  for (const [key, value] of Object.entries(context)) {
    if (key === "projectionOmissions") continue;
    const next = { ...selected, [key]: value };
    try {
      if (utf8Length(JSON.stringify(next)) <= maximum - 128) selected = next;
      else omitted.push({ field: truncateUtf8(key, 64), reason: "oversize" });
    } catch {
      omitted.push({ field: truncateUtf8(key, 64), reason: "serialization" });
    }
  }
  const output = () =>
    JSON.stringify({
      ...selected,
      ...(omitted.length
        ? { projectionTruncated: true, omittedCount: omitted.length, projectionOmissions: omitted }
        : {}),
    });
  while (utf8Length(output()) > maximum) {
    const key = Object.keys(selected).at(-1);
    if (!key)
      return JSON.stringify({
        projectionTruncated: true,
        omittedCount: omitted.length,
        projectionError: "metadata_oversize",
      });
    const { [key]: ignored, ...rest } = selected;
    void ignored;
    selected = rest;
    omitted.push({ field: truncateUtf8(key, 64), reason: "oversize" });
  }
  return output();
}
export function parseClickRequestContext(raw: unknown): ClickRequestContext {
  if (typeof raw !== "string" || utf8Length(raw) > REQUEST_CONTEXT_MAX_BYTES) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([key, value]) =>
          key !== "__proto__" &&
          (["string", "number", "boolean"].includes(typeof value) ||
            (key === "projectionOmissions" &&
              Array.isArray(value) &&
              value.every((item) => item && typeof item.field === "string" && typeof item.reason === "string")) ||
            // #304 影子证据：bot_reason / bot_evidence 是证据 token 数组（有界，防数组放大）。
            ((key === "bot_reason" || key === "bot_evidence") &&
              Array.isArray(value) &&
              value.length <= 32 &&
              value.every((item) => typeof item === "string" && utf8Length(item) <= 64)) ||
            // detectionIds：botManagement 数字数组（有界，防数组放大）。
            (key === "detectionIds" &&
              Array.isArray(value) &&
              value.length <= 32 &&
              value.every((item) => typeof item === "number" && Number.isFinite(item)))) &&
          (typeof value !== "number" || Number.isFinite(value)),
      ),
    ) as ClickRequestContext;
  } catch {
    return {};
  }
}
