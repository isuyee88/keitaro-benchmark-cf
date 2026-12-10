// postback-outbound.ts —— 转化出站引擎（#137 P1）
// 转化入库后仅按显式 campaign.s2s_postbacks / source.s2s_postback 触发出站 fetch。
// Network postback_url 是联盟回调入口备注，offer_parameters 只用于 Offer 点击出站。
// M7 同步简化：postback 路由内直接 fetch + 可配超时（默认 5s），失败不回滚转化（502 让上游重试）。
// M7+ 异步队列：Queues or DO Alarms 改造，加指数退避重试。
import type { D1Database } from "@cloudflare/workers-types";
import { queryOne } from "../infra/db";
import type { ConversionRecord } from "./conversions";
import {
  isAllowedOutboundPostbackDestination,
  isAllowedOutboundPostbackUrlTemplate,
  MAX_POSTBACK_TARGETS,
} from "./outbound-url";
import { POSTBACK_STATUSES, readSourcePostbackScope } from "../../shared/postback-statuses";
import { parseS2SStatusMapping, type S2SStatusMapping } from "../../shared/s2s-status-mapping";
import { sourcePostbackEnabled } from "./conversion-type-postback";
import type { ConversionType } from "./settings";

export interface S2SPostback {
  name: string;
  value: string; // URL 模板
  method?: "GET" | "POST";
  statuses?: string[]; // 空数组=全发
  params?: Array<{ name: string; value: string }>;
}

export interface CampaignEntity {
  id: string;
  s2s_postbacks?: string | null; // JSON 序列化的 S2SPostback[]
}

export interface SourceEntity {
  id: string;
  s2s_postback?: string | null; // URL 模板字符串
  s2s_statuses?: string | null; // JSON status list; missing/empty preserves unrestricted delivery.
  s2s_status_mapping?: string | null; // #348：JSON 状态字典 {"sale":"converted"}，供 {status:mapping} 改写
  s2s_min_payout?: number | null; // 0078：最低回传金额门槛（0=不限）
}

export function loadSourcePostback(db: D1Database, sourceId: string) {
  return queryOne<SourceEntity>(
    db,
    "SELECT id, s2s_postback, s2s_statuses, s2s_status_mapping, s2s_min_payout FROM sources WHERE id = ?",
    [sourceId],
  );
}

export interface NetworkEntity {
  id: string;
  postback_url?: string | null; // 联盟→跟踪器回调入口备注，不能用作出站目标
  offer_parameters?: string | null; // JSON 序列化的 [{name, value}] 参数行
}

export interface PostbackRequest {
  url: string;
  method: "GET" | "POST";
  body?: string;
  idempotencyKey?: string;
  entityType?: "campaign_id" | "source_id" | "network_id";
  entityId?: string;
}

export interface PostbackResult {
  url: string;
  method: string;
  status?: number;
  error?: string;
  latency: number; // ms
  attempts: number;
  entityType?: "campaign_id" | "source_id" | "network_id";
  entityId?: string;
  queueState?: "delivered" | "deferred" | "failed" | "lease_lost";
}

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
/** 延迟宏（drain 时从点击上下文解析，见 postback-outbox 投递）：{external_id} / {sub_id_1..10}（支持 `_` 原样前缀）。
 * 写入时 rec 无可解析值 → 模板保持字面量入 outbox；投递前用 conversion_click_context 补齐，
 * 上下文或值缺失则延后而非发出注定 4xx 的占位符（2026-12-07 PropellerAds 400 实证）。 */
const DEFERRED_MACRO_NAMES = new Set<string>([
  "external_id",
  ...Array.from({ length: 10 }, (_, i) => `sub_id_${i + 1}`),
]);
const DEFERRED_MACRO_RE = /\{(_?)(external_id|sub_id_[1-9]|sub_id_10)\}/gi;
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
    const value = name === "external_id" ? ctx.externalId : ctx.subIds?.[Number(name.slice("sub_id_".length)) - 1];
    if (typeof value !== "string" || value.length === 0) {
      unresolved.push(whole);
      return whole;
    }
    return rawPrefix === "_" ? value : encodeURIComponent(value);
  });
  return { url: next, unresolved };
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
    default: {
      // 基础宏忽略参数变体（{click_id:x} 等价 {click_id}），保持既有行为不变
      const values: Record<string, string> = {
        click_id: rec.clickId || "",
        conversion_id: rec.rawTid ?? rec.conversionId ?? "",
        tid: rec.rawTid ?? rec.conversionId ?? "",
        payout: rec.payout !== undefined ? String(rec.payout) : "",
        cost: rec.cost !== undefined ? String(rec.cost) : "",
        offer_id: rec.offerId || "",
        campaign_id: rec.campaignId || "",
      };
      return values[name] ?? "";
    }
  }
}

function replacePlaceholders(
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

function isS2SPostback(value: unknown): value is S2SPostback {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<S2SPostback>;
  if (typeof row.name !== "string" || !row.name.trim() || row.name.length > 100) return false;
  if (typeof row.value !== "string" || row.value.length > 2048 || !isAllowedOutboundPostbackUrlTemplate(row.value))
    return false;
  if (row.method !== undefined && row.method !== "GET" && row.method !== "POST") return false;
  if (
    row.statuses !== undefined &&
    (!Array.isArray(row.statuses) ||
      row.statuses.length > POSTBACK_STATUSES.length ||
      row.statuses.some((status) => typeof status !== "string"))
  )
    return false;
  if (row.params !== undefined) {
    if (
      !Array.isArray(row.params) ||
      row.params.length > 20 ||
      row.params.some(
        (p) =>
          !p ||
          typeof p.name !== "string" ||
          !p.name.trim() ||
          p.name.length > 100 ||
          typeof p.value !== "string" ||
          p.value.length > 256,
      )
    )
      return false;
  }
  return true;
}

/** Revalidate JSON at runtime because old rows and direct DB writes bypass entity schemas. */
function parseS2SPostbacks(json: string | null | undefined): { rows: S2SPostback[]; invalidScopedTarget: boolean } {
  const empty = { rows: [], invalidScopedTarget: false };
  if (!json) return empty;
  try {
    const arr: unknown = JSON.parse(json);
    if (!Array.isArray(arr)) return empty;
    return {
      rows: arr.filter(isS2SPostback).slice(0, MAX_POSTBACK_TARGETS),
      // A declared Campaign URL with a corrupt scope is not permission to send to a different Source.
      invalidScopedTarget: arr.some((value: unknown) => {
        if (!value || typeof value !== "object") return false;
        const row = value as Partial<S2SPostback>;
        return (
          typeof row.value === "string" &&
          isAllowedOutboundPostbackUrlTemplate(row.value) &&
          row.statuses !== undefined &&
          (!Array.isArray(row.statuses) ||
            row.statuses.length > POSTBACK_STATUSES.length ||
            row.statuses.some((status) => typeof status !== "string"))
        );
      }),
    };
  } catch {
    return empty;
  }
}

function appendParams(
  template: string,
  params: Array<{ name: string; value: string }>,
  rec: ConversionRecord,
  mapping?: S2SStatusMapping,
): URL | null {
  const resolved = replacePlaceholders(template, rec, true, mapping);
  if (!isAllowedOutboundPostbackUrlTemplate(resolved)) return null;
  const url = new URL(resolved);
  for (const param of params)
    url.searchParams.append(param.name, replacePlaceholders(param.value, rec, false, mapping));
  url.hash = "";
  return url;
}

/** statuses 匹配：rec.status 与配置的 statuses 数组匹配决定是否发送。
 * - statuses 空数组/undefined = 全发
 * - 非空数组：rec.status 必须在 statuses 内（大小写不敏感）
 */
function shouldSend(rec: ConversionRecord, statuses: string[] | undefined): boolean {
  if (!statuses || statuses.length === 0) return true;
  if (!rec.status) return false;
  const normalized = rec.status.toLowerCase();
  return statuses.some((s) => s.toLowerCase() === normalized);
}

/** 构建显式 postback 请求数组（优先级：campaign > source）。
 * - campaign.s2s_postbacks 非空 → 只发 campaign 级
 * - campaign 无则降级 source.s2s_postback
 * - Network 兼容参数仅供旧调用方传入，绝不建立出站请求。
 */
export function buildPostbackRequests(
  rec: ConversionRecord,
  campaign: CampaignEntity | null,
  source: SourceEntity | null,
  _network: NetworkEntity | null = null,
  conversionTypes: ConversionType[] = [],
): PostbackRequest[] {
  const requests: PostbackRequest[] = [];

  // #348：Source 级状态字典（{status:mapping} 的映射来源）。解析失败回落无映射（原状态）——
  // 映射只改写展示值，不承担投递门槛职责（门槛是 s2s_statuses scope，失败关路）。
  const mappingResult = parseS2SStatusMapping(source?.s2s_status_mapping);
  const statusMapping =
    mappingResult.ok && Object.keys(mappingResult.mapping).length > 0 ? mappingResult.mapping : undefined;

  // 优先级 1：campaign.s2s_postbacks（数组，可多条）
  const campaignPostbacks = parseS2SPostbacks(campaign?.s2s_postbacks);
  if (campaignPostbacks.rows.length > 0) {
    for (const pb of campaignPostbacks.rows) {
      if (!shouldSend(rec, pb.statuses)) continue;
      const method = pb.method === "POST" ? "POST" : "GET";
      const url = appendParams(pb.value, pb.params ?? [], rec, statusMapping);
      if (!url) continue;

      if (method === "POST") {
        const body = url.searchParams.toString();
        url.search = "";
        requests.push({ url: url.toString(), method: "POST", body, entityType: "campaign_id", entityId: campaign?.id });
      } else {
        requests.push({ url: url.toString(), method: "GET", entityType: "campaign_id", entityId: campaign?.id });
      }
    }
    return requests; // campaign 级非空，忽略 source/network
  }
  if (campaignPostbacks.invalidScopedTarget) return [];

  // 优先级 2：source.s2s_postback（单条 URL 模板）
  if (source?.s2s_postback) {
    if (!sourcePostbackEnabled(rec.status, conversionTypes)) return [];
    const minPayout = Number(source.s2s_min_payout ?? 0);
    const amount = Math.max(Number(rec.revenue ?? 0), Number(rec.payout ?? 0));
    if (Number.isFinite(minPayout) && minPayout > 0 && amount < minPayout) return [];
    const scope = readSourcePostbackScope(source.s2s_statuses);
    if (!scope.ok || !shouldSend(rec, scope.statuses)) return [];
    const url = appendParams(source.s2s_postback, [], rec, statusMapping);
    if (url) requests.push({ url: url.toString(), method: "GET", entityType: "source_id", entityId: source.id });
    if (requests.length > 0) return requests;
  }

  return [];
}

/** 并发发送 postback 请求，每条最多重试两次。
 * - fetch 成功/失败/超时均视为完成（不抛错），落 admin_logs 供人工审计
 * - 只重试 408/425/429/5xx 与网络错误；3xx 不跟随，避免跳转到内部网络
 * - 返回值不包含响应体或原始错误，避免把外部回传数据写入日志
 */
export async function sendPostbackRequests(
  requests: PostbackRequest[],
  timeoutMs = 5000,
  maxRetries = 2,
): Promise<PostbackResult[]> {
  const timeout = Number.isFinite(timeoutMs) ? Math.min(Math.max(timeoutMs, 1), 600_000) : 5000;
  const retries = Math.min(Math.max(Math.trunc(maxRetries), 0), 2);
  return Promise.all(
    requests.map(async (req): Promise<PostbackResult> => {
      // Persisted jobs and manual retries can predate configuration validation.
      // Enforce the destination policy again at the final fetch boundary.
      if (!isAllowedOutboundPostbackDestination(req.url)) {
        return { url: req.url, method: req.method, error: "invalid_outbound_url", latency: 0, attempts: 0 };
      }
      const start = Date.now();
      let lastError = "network error";
      for (let attempt = 1; attempt <= retries + 1; attempt += 1) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);
        try {
          const response = await fetch(req.url, {
            method: req.method,
            headers: {
              ...(req.method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
              ...(req.idempotencyKey ? { "Idempotency-Key": req.idempotencyKey } : {}),
            },
            body: req.body,
            signal: controller.signal,
            redirect: "manual",
          });
          void response.body?.cancel().catch(() => undefined);
          const retryable =
            response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500;
          if (retryable && attempt <= retries) {
            await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** (attempt - 1)));
            continue;
          }
          return {
            url: req.url,
            method: req.method,
            status: response.status,
            latency: Date.now() - start,
            attempts: attempt,
          };
        } catch (error) {
          lastError = (error as { name?: unknown } | null)?.name === "AbortError" ? "timeout" : "network error";
          if (attempt <= retries) {
            await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** (attempt - 1)));
            continue;
          }
        } finally {
          clearTimeout(timer);
        }
      }
      return { url: req.url, method: req.method, error: lastError, latency: Date.now() - start, attempts: retries + 1 };
    }),
  );
}
