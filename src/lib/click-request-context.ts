import * as ipaddr from "ipaddr.js";
import { CLICK_REQUEST_CONTEXT_MAX_BYTES, truncateUtf8, utf8Length } from "../../shared/click-field-registry";
import type { IpMode } from "./settings";

export interface ProjectionOmission {
  field: string;
  reason: "oversize" | "serialization" | "not_projected";
}
export type ClickRequestContext = Record<string, string | number | boolean | readonly string[] | ProjectionOmission[]>;
export type ClickIpSource = "cloudflare_header" | "click_api_asserted";

export interface ClickIpPrivacyOptions {
  ipMode?: IpMode;
  /** 可选 HMAC 密钥（如 CLICK_TOKEN_SECRET / IP_HASH_PEPPER）；缺省回退 SHA-256 截断 128-bit。 */
  ipHashSecret?: string;
  /** 当 Click API 显式断言 IP 或需覆盖 cf-connecting-ip 时传入。 */
  ipOverride?: string;
  ipSource?: ClickIpSource;
}

const textEncoder = new TextEncoder();

/**
 * 截断 IP：IPv4 → /24 (`a.b.c.0`)，IPv6（含 IPv4-mapped `::ffff:a.b.c.d`）→ IPv4 /24 或 IPv6 /48 (`g1:g2:g3::`)。
 * 非法 IP 字符串返回 null，避免把畸形输入原样写入存储。
 */
export function truncateIpAddress(rawIp: string): string | null {
  const trimmed = rawIp.trim();
  if (!trimmed) return null;
  try {
    const parsed = ipaddr.process(trimmed);
    if (parsed.kind() === "ipv4") {
      const octets = (parsed as ipaddr.IPv4).toByteArray();
      return `${octets[0]}.${octets[1]}.${octets[2]}.0`;
    }
    const bytes = (parsed as ipaddr.IPv6).toByteArray();
    const g1 = ((bytes[0] << 8) | bytes[1]).toString(16);
    const g2 = ((bytes[2] << 8) | bytes[3]).toString(16);
    const g3 = ((bytes[4] << 8) | bytes[5]).toString(16);
    return `${g1}:${g2}:${g3}::`;
  } catch {
    return null;
  }
}

/**
 * 哈希 IP：优先使用 HMAC-SHA256(secret, canonicalIp)，无密钥时回退 SHA-256(canonicalIp)，
 * 统一截断 128-bit（32 个小写 hex 字符，带 `h1:` 版本前缀）。
 */
export async function hashIpAddress(rawIp: string, secret?: string): Promise<string | null> {
  const trimmed = rawIp.trim();
  if (!trimmed) return null;
  let canonical: string;
  try {
    canonical = ipaddr.process(trimmed).toNormalizedString();
  } catch {
    canonical = trimmed;
  }
  const payload = textEncoder.encode(canonical);
  let digestBytes: Uint8Array;
  if (secret && secret.length > 0) {
    const key = await crypto.subtle.importKey(
      "raw",
      textEncoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    digestBytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, payload));
  } else {
    digestBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", payload));
  }
  const hex128 = Array.from(digestBytes.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
  return `h1:${hex128}`;
}

/**
 * 根据 `ipMode` 处理 IP（唯一收口点）：
 * - `"full"`: 保留原始 IP（截断 128 字节以内）
 * - `"truncate"`: IPv4 /24、IPv6 /48
 * - `"hash"`: HMAC-SHA256 / SHA-256 截断 128-bit（`h1:<32hex>`）
 * - `"none"`: 不写 `ip` 键
 */
export async function transformIpForPrivacy(
  rawIp: string | undefined,
  mode: IpMode = "full",
  secret?: string,
): Promise<string | undefined> {
  if (!rawIp || mode === "none") return undefined;
  const trimmed = rawIp.trim();
  if (!trimmed) return undefined;
  if (mode === "full") return utf8Length(trimmed) <= 128 ? trimmed : undefined;
  if (mode === "truncate") return truncateIpAddress(trimmed) ?? undefined;
  if (mode === "hash") return (await hashIpAddress(trimmed, secret)) ?? undefined;
  return undefined;
}

/** 对已有 ClickRequestContext 同步/异步应用 ipMode（供异步富化或统一出口复用）。 */
export async function applyIpModeToClickRequestContext(
  context: ClickRequestContext,
  options: ClickIpPrivacyOptions = {},
): Promise<ClickRequestContext> {
  const mode: IpMode = options.ipMode ?? "full";
  const rawIp =
    typeof options.ipOverride === "string" && options.ipOverride.trim()
      ? options.ipOverride.trim()
      : typeof context.ip === "string"
        ? context.ip
        : undefined;
  const next: ClickRequestContext = { ...context };
  if (options.ipSource) next.ipSource = options.ipSource;
  if (mode === "none") {
    delete next.ip;
    return next;
  }
  const transformed = await transformIpForPrivacy(rawIp, mode, options.ipHashSecret);
  if (transformed) next.ip = transformed;
  else delete next.ip;
  return next;
}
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
  const result: ClickRequestContext = {};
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
  if (omissions.length) result.projectionOmissions = omissions;
  // AE is a bounded projection; non-allowlisted cf fields are silently skipped rather than stored per click.
  return result;
}

/**
 * 异步收口入口：提取请求上下文并按 `privacy.ipMode` 处理 IP（full / truncate / hash / none），
 * 保证 AE blob19、D1 `conversion_click_context`、DO `network` 共用同一出口，同时保留 country/colo/asn 与风控派生字段。
 */
export async function extractClickRequestContextWithPrivacy(
  request: { headers: Headers; cf?: unknown },
  options: ClickIpPrivacyOptions = {},
): Promise<ClickRequestContext> {
  const base = extractClickRequestContext(request);
  return applyIpModeToClickRequestContext(base, options);
}
export function serializeClickRequestContext(context: ClickRequestContext): string {
  return boundedJson(context, CLICK_REQUEST_CONTEXT_MAX_BYTES);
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
