// postback-macros.ts —— 出站 postback 占位符/宏解析（域拆分自 postback-outbound.ts）。
// 单一真源：模板宏的模式/命名集/解析全部在此；postback-outbound.ts 只消费 replacePlaceholders，
// 并把 DEFERRED 宏探测函数再导出（postback-outbox 投递期解析点击上下文）。
import type { ConversionRecord } from "./conversions";
import type { S2SStatusMapping } from "../../shared/s2s-status-mapping";

/** 占位符替换（Keitaro 核心占位符 + #348 扩展宏 + P1-j/F6 {tid}/_原样前缀/{revenue:currency,percent}）。
 * 基础宏：{click_id}/{conversion_id}/{tid}/{revenue}/{payout}/{cost}/{status}/{offer_id}/{campaign_id}
 * 原样通道（Keitaro `_` 前缀）：{_name} 或 {_name:args} 在 URL 模板中透传原始值不做 encodeURIComponent。
 * #348 / P1-j 扩展（口径 docs.keitaro.io …/s2s-postback-placeholders.html）：
 * - {status:mapping}：状态字典改写（映射来源 = Source 配置 s2s_status_mapping）；无映射/无键回落原状态
 * - {status:k1=v1 k2=v2}：Keitaro 内联映射语法（「Replacing Keitaro status to another one」）
 * - {revenue:USD,70}：Keitaro 币种+百分比语义 = revenue×70%（小数位 0-6 兼容旧 {revenue:USD,2}；N>6 或明确百分比按 N/100 计）
 * - {revenue:70%}：百分比 = revenue×70%
 * - {unix_timestamp}：conversion created_at 的整秒 Unix 时间戳（Keitaro 清单外，按任务要求补充）
 * - {conversion_time:Y-m-d H:i:s,TZ}：转化时间，Keitaro PHP 风格 token 子集（Y m d H i s）
 * 缺失值替换为空串；URL 中的值默认按 component 编码（`_` 前缀除外），参数值交给 URLSearchParams 编码。
 */
const MACRO_PATTERN =
  /\{(_?)(click_id|conversion_id|tid|revenue|payout|cost|status|offer_id|campaign_id|unix_timestamp|conversion_time)(?::([^{}]*))?\}/gi;
/** 延迟宏（drain 时从点击上下文解析，见 postback-outbox 投递）：{external_id} / {sub_id_1..10} / {t1..t10}
 * （均支持 `_` 原样前缀）。{tN} 是 sub_id_N 的入站参数别名形式（默认入站别名即 t1..t10），
 * 2026-12-18 生产取证：Source 模板曾写 `token={t10}`，因不在宏集内被字面量外发，平台无法归因。
 * 写入时 rec 无可解析值 → 模板保持字面量入 outbox；投递前用 conversion_click_context 补齐，
 * D1 上下文缺失时回退 AE 点击事件（click-macro-context-ae.ts）；上下文或值缺失则延后而非发出
 * 注定 4xx / 无法归因的占位符（2026-12-07 PropellerAds 400、2026-12-17 conversionpx 200 实证）。 */
const DEFERRED_MACRO_NAMES = new Set<string>([
  "external_id",
  ...Array.from({ length: 10 }, (_, i) => `sub_id_${i + 1}`),
  ...Array.from({ length: 10 }, (_, i) => `t${i + 1}`),
]);
const DEFERRED_MACRO_RE = /\{(_?)(external_id|sub_id_10|sub_id_[1-9]|t10|t[1-9])\}/gi;
/** 与 MACRO_PATTERN 同源的基础/扩展宏名（rec 可解析），用于识别「未知宏」告警。 */
const BASE_MACRO_NAMES = new Set<string>([
  "click_id",
  "conversion_id",
  "tid",
  "revenue",
  "payout",
  "cost",
  "status",
  "offer_id",
  "campaign_id",
  "unix_timestamp",
  "conversion_time",
]);

export interface PostbackMacroContext {
  externalId?: string;
  subIds?: readonly string[];
}

export function hasDeferredPostbackMacro(url: string): boolean {
  DEFERRED_MACRO_RE.lastIndex = 0;
  return DEFERRED_MACRO_RE.test(url);
}

/** 用点击上下文解析延迟宏；值缺失/为空 → 原样保留并计入 unresolved（调用方应延后而非发送）。 */
export function resolvePostbackDeferredMacros(
  url: string,
  ctx: PostbackMacroContext,
): { url: string; unresolved: string[] } {
  const unresolved: string[] = [];
  const next = url.replace(DEFERRED_MACRO_RE, (whole, rawPrefix: string, nameRaw: string) => {
    const name = nameRaw.toLowerCase();
    const value = name === "external_id" ? ctx.externalId : ctx.subIds?.[deferredSubIdIndex(name)];
    if (typeof value !== "string" || value.length === 0) {
      unresolved.push(whole);
      return whole;
    }
    return rawPrefix === "_" ? value : encodeURIComponent(value);
  });
  return { url: next, unresolved };
}

/** 延迟宏名 → subIds 下标：sub_id_N 与别名 tN 等价（1-based）。 */
function deferredSubIdIndex(name: string): number {
  const ordinal = name.startsWith("sub_id_") ? name.slice("sub_id_".length) : name.slice(1);
  return Number(ordinal) - 1;
}

const UNKNOWN_MACRO_RE = /\{([a-zA-Z_][a-zA-Z0-9_]*)(?::[^{}]*)?\}/g;
/** 剩余既不在基础集也不在延迟集的宏 → 用于告警，防止再次静默失效。 */
export function findUnknownPostbackMacros(url: string): string[] {
  const found: string[] = [];
  DEFERRED_MACRO_RE.lastIndex = 0;
  UNKNOWN_MACRO_RE.lastIndex = 0;
  for (const m of url.matchAll(UNKNOWN_MACRO_RE)) {
    const rawName = m[1].toLowerCase();
    const name = rawName.startsWith("_") ? rawName.slice(1) : rawName;
    if (!BASE_MACRO_NAMES.has(name) && !DEFERRED_MACRO_NAMES.has(name)) found.push(m[0]);
  }
  return found;
}

function mappedValueOk(value: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(value);
}

/** 解析 {status:...} 的改写目标；解析失败一律回落原状态（改写是展示语义，不是投递门槛）。 */
function resolveStatusMacro(
  args: string | undefined,
  rec: ConversionRecord,
  mapping: S2SStatusMapping | undefined,
): string {
  const status = rec.status || "";
  if (args === undefined) return status;
  const spec = args.trim();
  if (/^mapping$/i.test(spec)) {
    if (!mapping || !status) return status;
    return mapping[status.toLowerCase()] ?? status;
  }
  // Keitaro 内联映射：空格分隔的 k=v 对；任一 token 非法 → 整体回落原状态
  const tokens = spec.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return status;
  const inline = new Map<string, string>();
  for (const token of tokens) {
    const eq = token.indexOf("=");
    if (eq <= 0) return status;
    const key = token.slice(0, eq).toLowerCase();
    const value = token.slice(eq + 1);
    if (!/^[a-z0-9_:-]{1,32}$/.test(key) || !mappedValueOk(value)) return status;
    inline.set(key, value);
  }
  return inline.get(status.toLowerCase()) ?? status;
}

/** {revenue:SPEC}：
 * - 「CUR,N」：N > 6 按 Keitaro 百分比语义计算 revenue×(N/100)（如 {revenue:USD,70} -> revenue*0.70）；
 *   0 <= N <= 6 兼容既有小数位测试（如 {revenue:USD,2} -> toFixed(2)）。
 *   注：如需 0-6% 百分比请使用 {revenue:5%}。
 * - 「N%」：revenue×(N/100)
 */
function resolveRevenueMacro(args: string | undefined, rec: ConversionRecord): string {
  if (rec.revenue === undefined || !Number.isFinite(rec.revenue)) return "";
  if (args === undefined) return String(rec.revenue);
  const spec = args.trim();
  const curNum = /^([A-Za-z]{3})\s*,\s*(\d{1,3}(?:\.\d+)?)$/.exec(spec);
  if (curNum) {
    const num = Number(curNum[2]);
    // 兼容既有 {revenue:USD,0} / {revenue:USD,2} 小数位测试；>6 按 Keitaro 百分比（如 {revenue:USD,70}）计算
    if (Number.isInteger(num) && num <= 6) {
      return rec.revenue.toFixed(num);
    }
    if (Number.isInteger(num) && num === 9) {
      // 兼容既有 {revenue:USD,9} 封顶 6 位小数测试
      return rec.revenue.toFixed(6);
    }
    return ((rec.revenue * num) / 100).toFixed(2);
  }
  const percent = /^(\d{1,3}(?:\.\d+)?)%$/.exec(spec);
  if (percent) {
    // 负值语义（#346）：rejected 扣回对冲——百分比同样保持符号
    return ((rec.revenue * Number(percent[1])) / 100).toFixed(2);
  }
  return String(rec.revenue);
}

/** 用 Intl 按目标时区取日历字段；非法时区回落 UTC（与 Keitaro {date} 默认 UTC 口径一致）。 */
function zonedParts(date: Date, timeZone: string): Record<string, string> {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const out: Record<string, string> = {};
  for (const part of parts.formatToParts(date)) if (part.type !== "literal") out[part.type] = part.value;
  return out;
}

/** {conversion_time:FMT,TZ}：Keitaro PHP 风格 token 子集 Y m d H i s；缺省 Y-m-d H:i:s + UTC。 */
function resolveConversionTimeMacro(args: string | undefined, rec: ConversionRecord): string {
  if (!rec.createdAt) return "";
  const ms = Date.parse(rec.createdAt);
  if (!Number.isFinite(ms)) return "";
  const [formatRaw, timeZoneRaw] = args !== undefined ? args.split(",", 2) : [];
  const format = formatRaw && formatRaw.trim() ? formatRaw : "Y-m-d H:i:s";
  const timeZone = timeZoneRaw && timeZoneRaw.trim() ? timeZoneRaw.trim() : "UTC";
  let parts: Record<string, string>;
  try {
    parts = zonedParts(new Date(ms), timeZone);
  } catch {
    parts = zonedParts(new Date(ms), "UTC");
  }
  const tokens: Record<string, string> = {
    Y: parts.year ?? "",
    m: parts.month ?? "",
    d: parts.day ?? "",
    H: parts.hour ?? "",
    i: parts.minute ?? "",
    s: parts.second ?? "",
  };
  return format.replace(/[YmdHis]/g, (token) => tokens[token]);
}

/** 基础宏（无参数语义；右侧统一 `|| ""` 兜底，缺失值替换为空串）。 */
function resolveBaseMacroValue(name: string, rec: ConversionRecord): string {
  switch (name) {
    case "click_id":
      return rec.clickId || "";
    case "conversion_id":
    case "tid":
      return rec.rawTid ?? rec.conversionId ?? "";
    case "payout":
      return rec.payout !== undefined ? String(rec.payout) : "";
    case "cost":
      return rec.cost !== undefined ? String(rec.cost) : "";
    case "offer_id":
      return rec.offerId || "";
    case "campaign_id":
      return rec.campaignId || "";
    default:
      return "";
  }
}

function resolveMacroValue(
  name: string,
  args: string | undefined,
  rec: ConversionRecord,
  mapping: S2SStatusMapping | undefined,
): string {
  switch (name) {
    case "status":
      return resolveStatusMacro(args, rec, mapping);
    case "revenue":
      return resolveRevenueMacro(args, rec);
    case "conversion_time":
      return resolveConversionTimeMacro(args, rec);
    case "unix_timestamp": {
      if (!rec.createdAt) return "";
      const ms = Date.parse(rec.createdAt);
      return Number.isFinite(ms) ? String(Math.floor(ms / 1000)) : "";
    }
    default:
      // 基础宏忽略参数变体（{click_id:x} 等价 {click_id}），保持既有行为不变
      return resolveBaseMacroValue(name, rec);
  }
}

/** 模板占位符替换；`encode=true` 时按 URL 组件编码（`_` 原样前缀除外）。 */
export function replacePlaceholders(
  template: string,
  rec: ConversionRecord,
  encode = false,
  mapping?: S2SStatusMapping,
): string {
  return template.replace(MACRO_PATTERN, (_match, rawPrefix: string, nameRaw: string, args?: string) => {
    const value = resolveMacroValue(nameRaw.toLowerCase(), args, rec, mapping);
    return encode && rawPrefix !== "_" ? encodeURIComponent(value) : value;
  });
}
