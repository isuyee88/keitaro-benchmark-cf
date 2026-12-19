/**
 * @module shared/option-registry
 * Single source of truth for dimension option catalogs and runtime type guards.
 */
// option-registry.ts —— #980（P0 交互下拉化）：封闭值域统一注册表骨架。
// 目的：把分散在各处的值域资产（国家 / 回调状态 / 币种 ISO-4217 / 时区 IANA）收口到一个共享来源，
// 供 Settings / Flow 过滤器 / Offer 编辑 / 报表查询面复用，消除自由文本静默脏值（A8 断点）。
// 纯数据 + ECMA-402，无 DOM 依赖，Worker 与 Web 共用。
// 约定：写入端若是自由文本，读取端必须可还原（往返契约，见 AGENTS.md 清理硬约束）。
import { COUNTRY_CODES, COUNTRIES } from "./countries";

/** 复用既有国家资产（ISO 3166-1 alpha-2，已剔除 ZZ/XX 占位）。 */
export { COUNTRY_CODES, COUNTRIES } from "./countries";
/** 复用既有 S2S 回调状态枚举。 */
export { POSTBACK_STATUSES } from "./postback-statuses";

// ---------- Currency (ISO 4217) ----------
/** 校验约定：币种必须是三字母大写码（未知码作“展示为码文本”，写入端已按 ISO-4217 收口）。 */
export const CURRENCY_PATTERN = /^[A-Z]{3}$/;

/** 现流通且常用的 ISO-4217 三字母码（覆盖平台投放币种 USD/CAD/EUR/GBP 等）。 */
export const CURRENCY_CODES: readonly string[] = Object.freeze(
  (
    "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BOV BRL BSD BTN BWP BYN BZD " +
    "CAD CDF CHE CHF CHW CLF CLP CNY COP COU CRC CUC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP " +
    "GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HRK HTG HUF IDR ILS IMP INR IQD IRR ISK JEP JMD JOD JPY KES KGS " +
    "KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MXV " +
    "MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD " +
    "SHP SLE SLL SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD USN UYI UYU UYW UZS " +
    "VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW ZWL"
  ).split(" "),
);

/** 币种可选项（code + 英文名）；名字取 ECMA-402 DisplayNames，回退为码文本。 */
export const CURRENCIES: readonly Readonly<{ code: string; name: string }>[] = Object.freeze(
  CURRENCY_CODES.map((code) => {
    let name = code;
    try {
      name = new Intl.DisplayNames(["en"], { type: "currency", fallback: "code" }).of(code) ?? code;
    } catch {
      /* 环境无 DisplayNames 时回退码文本 */
    }
    return Object.freeze({ code, name });
  }).sort((a, b) => a.name.localeCompare(b.name, "en")),
);
const currencySet = new Set(CURRENCY_CODES);
/** 严格校验：必须是 ISO-4217 三字母大写码且在注册表内。 */
export const isValidCurrencyCode = (code: unknown): code is string =>
  typeof code === "string" && CURRENCY_PATTERN.test(code) && currencySet.has(code);

// ---------- Timezone (IANA) ----------
/** 兜底 IANA 时区子集（Intl.supportedValuesOf 不可用时的最小覆盖，含两侧常用投放时区）。 */
const FALLBACK_TIMEZONE_IDS: readonly string[] = Object.freeze([
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Asia/Hong_Kong",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "Europe/Moscow",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "America/Mexico_City",
  "Australia/Sydney",
  "Africa/Cairo",
  "Pacific/Auckland",
  "UTC",
]);

/** 全量 IANA 时区 + 指定偏移格式；漏掉重复或非法项。
 *  由 UI/值域消费方调用（每次调用重新计算，供下拉真实偏移；需常量集合时冻结返回副本）。 */
export function ianaTimeZoneIds(): readonly string[] {
  try {
    const list =
      typeof Intl !== "undefined" && typeof Intl.supportedValuesOf === "function"
        ? Intl.supportedValuesOf("timeZone")
        : [];
    if (list && list.length) return [...new Set(list)].sort();
  } catch {
    /* fall through */
  }
  return [...new Set(FALLBACK_TIMEZONE_IDS)].sort();
}

/** 校验是否为合法 IANA 时区（用 ECMA-402 构造决断，非法抛错则 false）。 */
export function isValidIanaTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export { COUNTRY_CODES as COUNTRY_CODE_OPTIONS, COUNTRIES as COUNTRY_OPTIONS };

// ---------- 维度值域（粗粒度、稳定，与 src/lib/dimensions.ts AE 槽位对齐） ----------
/** 设备类型：与 click AE blob 对齐。 */
export const DEVICE_TYPES: readonly string[] = Object.freeze(["desktop", "mobile", "tablet", "bot", "other"]);
/** 操作系统（粗粒度）。 */
export const OS_TYPES: readonly string[] = Object.freeze(["windows", "android", "ios", "macos", "linux", "other"]);
/** 浏览器（粗粒度，UA 解析回退 other）。 */
export const BROWSER_TYPES: readonly string[] = Object.freeze([
  "edge",
  "chrome",
  "firefox",
  "safari",
  "opera",
  "other",
]);
/** 可配 IP 分类（与 Campaign 名单 list-rules 的 LIST_IP_CLASS_VALUES 同值域；unclassified 不可配）。 */
export const IP_CLASS_OPTIONS: readonly string[] = Object.freeze(["clean", "hosting", "abuse", "vpn", "tor"]);

/** 维度枚举成员校验（大小写敏感，值与底层解析口径一致）。 */
export function isDimensionValue(set: readonly string[], value: unknown): value is string {
  return typeof value === "string" && set.includes(value);
}
/** Type guard checking if a value is a known device type option. */
export const isDevice = (v: unknown): v is string => isDimensionValue(DEVICE_TYPES, v);
/** Type guard checking if a value is a known OS option. */
export const isOs = (v: unknown): v is string => isDimensionValue(OS_TYPES, v);
/** Type guard checking if a value is a known browser option. */
export const isBrowser = (v: unknown): v is string => isDimensionValue(BROWSER_TYPES, v);
/** Type guard checking if a value is a known IP classification option. */
export const isIpClassValue = (v: unknown): v is string => isDimensionValue(IP_CLASS_OPTIONS, v);

/** RUM-only dimensions backed by D1 `rum_vitals_hourly` (not stored in CLICK_AE). */
export const RUM_ONLY_DIMENSIONS: readonly string[] = Object.freeze(["rumHost", "rumPath"]);
/** Shared dimensions supported by both CLICK_AE and D1 `rum_vitals_hourly`. */
export const RUM_SHARED_DIMENSIONS: readonly string[] = Object.freeze([
  "campaignId",
  "landingId",
  "country",
  "device",
  "browser",
]);
/** Type guard checking if a dimension key is exclusive to RUM reports. */
export const isRumOnlyDimension = (v: unknown): v is "rumHost" | "rumPath" => isDimensionValue(RUM_ONLY_DIMENSIONS, v);
