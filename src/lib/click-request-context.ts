import { truncateUtf8, utf8Length } from "../../shared/click-field-registry";
export interface ProjectionOmission {
  field: string;
  reason: "oversize" | "serialization" | "not_projected";
}
export type ClickRequestContext = Record<string, string | number | boolean | readonly string[] | ProjectionOmission[]>;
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
  "postalCode",
  "metroCode",
  "httpProtocol",
  "clientAcceptEncoding",
  "requestPriority",
  "tlsVersion",
  "tlsCipher",
  "tlsClientCiphersSha1",
  "tlsClientExtensionsSha1",
  "tlsClientExtensionsSha1Le",
  "tlsClientHelloLength",
  "clientTcpRtt",
  "clientQuicRtt",
  "edgeRequestKeepAliveStatus",
  "verifiedBotCategory",
  // clientTrustScore：Bot Management/Enterprise 缓存期可用；#304 影子证据源之一。
  "clientTrustScore",
];
const HEADERS: Record<string, string> = {
  ip: "cf-connecting-ip",
  cfRay: "cf-ray",
  xRequestedWith: "x-requested-with",
  secFetchMode: "sec-fetch-mode",
  secFetchDest: "sec-fetch-dest",
  secFetchSite: "sec-fetch-site",
  acceptLanguage: "accept-language",
  deviceModel: "sec-ch-ua-model",
  // Low-entropy Client Hints (sent by Chromium on HTTPS by default): UA consistency evidence.
  secChUa: "sec-ch-ua",
  secChUaPlatform: "sec-ch-ua-platform",
  secChUaMobile: "sec-ch-ua-mobile",
};
export function extractClickRequestContext(request: { headers: Headers; cf?: unknown }): ClickRequestContext {
  const cf = request.cf && typeof request.cf === "object" ? (request.cf as Record<string, unknown>) : {};
  const omissions: ProjectionOmission[] = [];
  const result: ClickRequestContext = { projection: "allowlist-v2", rawCfArchived: false, rawCfStatus: "not_archived" };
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
  for (const key of ["score", "verifiedBot", "staticResource", "ja3Hash", "ja4"] as const) {
    const value = bot?.[key];
    if (typeof value === "string") setText(key, value, 256);
    else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) result[key] = value;
  }
  const projectedCf = new Set([...CF_FIELDS, "isEUCountry", "edgeL4", "botManagement"]);
  for (const key of Object.keys(cf))
    if (!projectedCf.has(key)) omissions.push({ field: `cf.${truncateUtf8(key, 64)}`, reason: "not_projected" });
  if (omissions.length) result.projectionOmissions = omissions;
  // AE is a bounded projection. Restricted handshake/certificate material has no raw archive in this release.
  return result;
}
export function serializeClickRequestContext(context: ClickRequestContext): string {
  return boundedJson(context, 5120);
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
function isBoundedStringArray(value: unknown, maxItems: number, maxItemBytes: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= maxItems &&
    value.every((item) => typeof item === "string" && utf8Length(item) <= maxItemBytes)
  );
}
export function parseClickRequestContext(raw: unknown): ClickRequestContext {
  if (typeof raw !== "string" || utf8Length(raw) > 5120) return {};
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
            // #304 影子证据：bot_reason 是证据 token 数组（有界，防数组放大）。
            // B 阶段：ip_reason / ip_src 同为有界 token 数组。
            (key === "bot_reason" && isBoundedStringArray(value, 32, 64)) ||
            ((key === "ip_reason" || key === "ip_src") && isBoundedStringArray(value, 8, 128))) &&
          (typeof value !== "number" || Number.isFinite(value)),
      ),
    ) as ClickRequestContext;
  } catch {
    return {};
  }
}
