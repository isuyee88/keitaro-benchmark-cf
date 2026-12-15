import * as ipaddr from "ipaddr.js";
import { UAParser } from "ua-parser-js";
import {
  FLOW_FILTER_CATALOG,
  INBOUND_PARAMETER_KEYS,
  parseInboundAliases,
  type InboundAliasInput,
  type InboundAliases,
} from "../../shared/flow-filters";
import { isLikelyBot, parseBrowser, parseDevice, parseOs, parseKeyword, searchEngineName } from "./dimensions";

export type ClickInputUnavailableReason = "not_provided" | "invalid" | "not_identified" | "provider_unavailable";
export type ClickInputValue =
  { state: "available"; value: string } | { state: "unavailable"; reason: ClickInputUnavailableReason };

export interface NormalizedClickInput {
  /** Request parameters remain separate from canonical aliases and trusted enrichment. */
  readonly parameters: Readonly<Record<string, string>>;
  readonly canonical: Readonly<Record<string, string>>;
  readonly values: Readonly<Record<string, ClickInputValue>>;
  readonly now: number;
  readonly warnings: readonly string[];
}

export interface ClickInputOptions {
  url: URL;
  headers?: { get(name: string): string | null };
  cf?: Readonly<Record<string, unknown>>;
  /** Supply the trusted edge IP explicitly. Query parameters and X-Forwarded-For are not trusted here. */
  ip?: string;
  now?: number;
  campaignAliases?: InboundAliasInput;
  sourceAliases?: InboundAliasInput;
  globalAliases?: InboundAliasInput;
  sourceFallback?: string;
  /** Result of the configured Bot rules, if already evaluated by the caller. */
  isBot?: boolean;
}

const available = (value: string): ClickInputValue => ({ state: "available", value });
const unavailable = (reason: ClickInputUnavailableReason = "not_provided"): ClickInputValue => ({
  state: "unavailable",
  reason,
});
const dangerousNames = new Set(["__proto__", "prototype", "constructor"]);
function clean(value: string, limit = 2048): string {
  return value
    .split("")
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code > 31 && code !== 127;
    })
    .join("")
    .trim()
    .slice(0, limit);
}

function cfText(cf: ClickInputOptions["cf"], key: string, limit = 128): ClickInputValue {
  const raw = cf?.[key];
  if (raw === undefined || raw === null || raw === "") return unavailable();
  if (typeof raw !== "string") return unavailable("invalid");
  const value = clean(raw, limit);
  return value ? available(value) : unavailable();
}

function firstValue(
  query: Readonly<Record<string, string>>,
  names: readonly string[],
): { present: boolean; value: string } {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(query, name)) return { present: true, value: query[name] };
  }
  return { present: false, value: "" };
}

function canonicalNames(key: string): string[] {
  if (key === "source") return ["source_id", "source", "utm_source"];
  if (key === "keyword") return ["keyword", "utm_term", "utm_kwd"];
  if (key === "external_id") return ["external_id", "externalId", "ext_id"];
  if (key === "ad_campaign_id") return ["ad_campaign_id", "adCampaignId"];
  if (key === "creative_id") return ["creative_id", "creativeId"];
  if (key === "sub_id_1") return ["sub_id_1", "sub_id", "subid", "s1", "subid1", "sub1"];
  if (/^sub_id_\d+$/.test(key)) {
    const n = key.slice(7);
    return [key, `s${n}`, `subid${n}`, `sub${n}`];
  }
  return [key];
}

function readAliases(
  input: InboundAliasInput | undefined,
  label: string,
): { aliases: InboundAliases; warnings: string[] } {
  const parsed = parseInboundAliases(input);
  return parsed.ok
    ? { aliases: parsed.aliases, warnings: [] }
    : { aliases: {}, warnings: [`invalid_aliases:${label}`] };
}

type ParsedUaResult = ReturnType<UAParser["getResult"]>;

function browserVersion(ua: string, parsed?: () => ParsedUaResult): ClickInputValue {
  for (const expression of [
    /(?:EdgA?|EdgiOS)\/([\d.]+)/i,
    /(?:OPR|Opera)\/([\d.]+)/i,
    /(?:Firefox|FxiOS)\/([\d.]+)/i,
    /(?:Chrome|CriOS|Chromium)\/([\d.]+)/i,
    /Version\/([\d.]+).*Safari/i,
  ]) {
    const value = expression.exec(ua)?.[1];
    if (value) return available(value.slice(0, 64));
  }
  const fallback = parsed?.().browser.version;
  if (fallback) return available(clean(fallback, 64));
  return unavailable("not_identified");
}

function osVersion(ua: string, parsed?: () => ParsedUaResult): ClickInputValue {
  for (const expression of [
    /(?:iPhone|CPU(?: iPhone)?) OS ([\d_]+)/i,
    /Android[ /]([\d.]+)/i,
    /Windows NT ([\d.]+)/i,
    /Mac OS X[ /]([\d_]+)/i,
  ]) {
    const value = expression.exec(ua)?.[1];
    if (value) return available(value.replace(/_/g, ".").slice(0, 64));
  }
  const fallback = parsed?.().os.version;
  if (fallback) return available(clean(fallback, 64));
  return unavailable("not_identified");
}

const DEVICE_UA_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\biPhone\b/i, "iPhone"],
  [/\biPad\b/i, "iPad"],
  [/\biPod\b/i, "iPod"],
];

function isValidDeviceToken(token: string | undefined): token is string {
  return Boolean(token && !/^wv$/i.test(token) && !/^K$/i.test(token.trim()));
}

function deviceModel(ua: string, parsed?: () => ParsedUaResult): ClickInputValue {
  for (const [pattern, label] of DEVICE_UA_PATTERNS) {
    if (pattern.test(ua)) return available(label);
  }
  const android = /Android[ /][^;)]+;\s*(?:[a-z]{2}(?:[-_][A-Z]{2})?;\s*)?([^;)]+?)(?:\s+Build\/[^;)]*)?(?:;|\))/i.exec(
    ua,
  )?.[1];
  if (isValidDeviceToken(android)) return available(clean(android, 128));
  const device = parsed?.().device;
  const model = device?.model?.trim();
  if (isValidDeviceToken(model)) {
    const vendor = device?.vendor?.trim();
    const label = vendor && !model.toLowerCase().startsWith(vendor.toLowerCase()) ? `${vendor} ${model}` : model;
    return available(clean(label, 128));
  }
  return unavailable("not_identified");
}

function preferredLocale(value: string): { language: ClickInputValue; locale: ClickInputValue } {
  const candidates = value
    .split(",")
    .slice(0, 30)
    .map((part, index) => {
      const [locale, ...attributes] = part.trim().split(";");
      const quality = attributes.find((item) => item.trim().startsWith("q="));
      const q = quality ? Number(quality.trim().slice(2)) : 1;
      return { locale, q, index };
    })
    .filter(
      (item) =>
        /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(item.locale) &&
        Number.isFinite(item.q) &&
        item.q > 0 &&
        item.q <= 1,
    )
    .sort((a, b) => b.q - a.q || a.index - b.index);
  const locale = candidates[0]?.locale;
  return locale
    ? { language: available(locale.split("-")[0].toLowerCase()), locale: available(locale.slice(0, 64)) }
    : { language: unavailable(), locale: unavailable() };
}

function referrerFields(referrer: string, source: string): { site: ClickInputValue; search: ClickInputValue } {
  if (!referrer) return { site: available(source), search: available("") };
  try {
    const url = new URL(referrer);
    if (url.protocol !== "https:" && url.protocol !== "http:")
      return { site: unavailable("invalid"), search: unavailable("invalid") };
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const search = searchEngineName(host).toLowerCase();
    return { site: available(host), search: available(search) };
  } catch {
    return { site: unavailable("invalid"), search: unavailable("invalid") };
  }
}

function collectQueryParameters(url: URL): Record<string, string> {
  const parameters: Record<string, string> = {};
  let queryCount = 0;
  for (const [name, value] of url.searchParams) {
    if (queryCount++ >= 200) break;
    if (name.length > 64 || dangerousNames.has(name) || Object.prototype.hasOwnProperty.call(parameters, name))
      continue;
    parameters[name] = clean(value);
  }
  return parameters;
}

function resolveCanonicalParameters(
  options: ClickInputOptions,
  parameters: Record<string, string>,
): { canonical: Record<string, string>; warnings: string[] } {
  const campaign = readAliases(options.campaignAliases, "campaign");
  const source = readAliases(options.sourceAliases, "source");
  const global = readAliases(options.globalAliases, "global");
  const canonical: Record<string, string> = {};
  const referer = options.headers?.get("referer") ?? "";
  for (const key of INBOUND_PARAMETER_KEYS) {
    const candidate = firstValue(parameters, [
      ...(campaign.aliases[key] ?? []),
      ...(source.aliases[key] ?? []),
      ...canonicalNames(key),
      ...(global.aliases[key] ?? []),
    ]);
    if (key === "source" && !candidate.present) canonical[key] = clean(options.sourceFallback ?? "", 128);
    else if (key === "keyword" && !candidate.present) canonical[key] = parseKeyword(options.url, referer);
    else
      canonical[key] = candidate.value.slice(0, key === "cost" || key === "currency" || key === "source" ? 128 : 2048);
  }
  return { canonical, warnings: [...campaign.warnings, ...source.warnings, ...global.warnings] };
}

function populateClientDimensions(
  values: Record<string, ClickInputValue>,
  options: ClickInputOptions,
  parameters: Record<string, string>,
  sourceValue: string,
): void {
  const ua = clean(options.headers?.get("user-agent") ?? "");
  let cachedUa: ParsedUaResult | undefined;
  const parsedUa = () => (cachedUa ??= new UAParser(ua).getResult());
  const referrer = clean(options.headers?.get("referer") ?? "");
  const bot = options.isBot ?? isLikelyBot(ua);
  values.user_agent = available(ua);
  values.device = bot ? available("bot") : ua ? available(parseDevice(ua)) : unavailable();
  values.device_model = deviceModel(ua, parsedUa);
  const os = parseOs(ua);
  const browser = parseBrowser(ua);
  values.os = os === "other" ? unavailable("not_identified") : available(os);
  values.browser = browser === "other" ? unavailable("not_identified") : available(browser);
  values.os_version = osVersion(ua, parsedUa);
  values.browser_version = browserVersion(ua, parsedUa);
  values.bot = available(String(bot));
  values.referrer = available(referrer);
  values.empty_referrer = available(String(!referrer));
  values.x_requested_with = available(clean(options.headers?.get("x-requested-with") ?? ""));
  const locales = preferredLocale(options.headers?.get("accept-language") ?? "");
  values.language = locales.language;
  values.browser_locale = locales.locale;
  const referring = referrerFields(referrer, sourceValue);
  values.site = referring.site;
  values.search_engine = Object.prototype.hasOwnProperty.call(parameters, "se_referrer")
    ? referrerFields(parameters.se_referrer, "").search
    : referring.search;
}

function populateEdgeGeoAndIp(values: Record<string, ClickInputValue>, options: ClickInputOptions): void {
  const country = cfText(options.cf, "country");
  values.country =
    country.state === "available"
      ? /^[A-Za-z]{2}$/.test(country.value)
        ? available(country.value.toUpperCase())
        : unavailable("invalid")
      : country;
  values.city = cfText(options.cf, "city");
  values.continent = cfText(options.cf, "continent");
  values.isp = cfText(options.cf, "asOrganization");
  const region = cfText(options.cf, "regionCode");
  values.region =
    region.state === "available" && values.country.state === "available"
      ? available(`${values.country.value}_${region.value.toUpperCase()}`)
      : region.state === "available"
        ? unavailable()
        : region;
  const asn = options.cf?.asn;
  values.asn =
    typeof asn === "number" && Number.isSafeInteger(asn) && asn > 0
      ? available(String(asn))
      : unavailable(asn == null ? "not_provided" : "invalid");
  if (!options.ip) return;
  try {
    if (options.ip.includes("%")) throw new Error("scoped IP is not an edge address");
    const parsed = ipaddr.process(options.ip);
    values.ip = available(parsed.toString());
    values.ipv6 = available(String(parsed.kind() === "ipv6"));
  } catch {
    values.ip = unavailable("invalid");
    values.ipv6 = unavailable("invalid");
  }
}

export function normalizeClickInput(options: ClickInputOptions): NormalizedClickInput {
  const parameters = collectQueryParameters(options.url);
  const { canonical, warnings } = resolveCanonicalParameters(options, parameters);
  const values: Record<string, ClickInputValue> = Object.fromEntries(
    FLOW_FILTER_CATALOG.map((item) => [
      item.type,
      // provider 依赖的过滤器（proxy/ip_class 等）在未注入信誉结果前一律标记 provider 不可用，
      // 而不是伪装成“请求没带这个参数”。
      unavailable(item.dependency === "provider" ? "provider_unavailable" : "not_provided"),
    ]),
  );
  for (const key of INBOUND_PARAMETER_KEYS) values[key] = available(canonical[key]);
  values.sourceid = available(canonical.source);
  values.subid = available(canonical.sub_id_1);
  populateClientDimensions(values, options, parameters, canonical.source);
  populateEdgeGeoAndIp(values, options);
  return {
    parameters,
    canonical,
    values,
    now: options.now ?? Date.now(),
    warnings,
  };
}
