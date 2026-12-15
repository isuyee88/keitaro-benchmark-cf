// postback-outbound.ts —— 转化出站引擎（#137 P1）
// 转化入库后仅按显式 campaign.s2s_postbacks / source.s2s_postback 触发出站 fetch。
// Network postback_url 是联盟回调入口备注，offer_parameters 只用于 Offer 点击出站。
// M7 同步简化：postback 路由内直接 fetch + 可配超时（默认 5s），失败不回滚转化（502 让上游重试）。
// M7+ 异步队列：Queues or DO Alarms 改造，加指数退避重试。
// 宏解析（占位符/时间/币种/状态改写）单一真源在 postback-macros.ts；本文件只消费 replacePlaceholders。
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
import { replacePlaceholders } from "./postback-macros";
export {
  hasDeferredPostbackMacro,
  resolvePostbackDeferredMacros,
  findUnknownPostbackMacros,
  type PostbackMacroContext,
} from "./postback-macros";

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
  /** Outbox task identity and conversion snapshot for audit/system logs. */
  conversionId?: string;
  clickId?: string | null;
  conversionStatus?: string | null;
  revenue?: number | null;
  payout?: number | null;
  currency?: string | null;
  targetIndex?: number;
  /** true = another automatic retry is scheduled; false = terminal/stopped. */
  retryable?: boolean;
  terminal?: boolean;
  failureReason?: string;
  nextAttemptAt?: string;
}

/** statuses 阵列有效性（长度 ≤ 全状态集、全字符串）；isS2SPostback 与 parseS2SPostbacks 共用。 */
function validPostbackStatuses(statuses: unknown): boolean {
  return (
    Array.isArray(statuses) &&
    statuses.length <= POSTBACK_STATUSES.length &&
    statuses.every((status) => typeof status === "string")
  );
}

/** params 阵列有效性（长度 ≤ 20，每项 name/value 均合法）。 */
function validPostbackParams(params: unknown): boolean {
  return (
    Array.isArray(params) &&
    params.length <= 20 &&
    params.every(
      (p) =>
        !!p &&
        typeof p.name === "string" &&
        !!p.name.trim() &&
        p.name.length <= 100 &&
        typeof p.value === "string" &&
        p.value.length <= 256,
    )
  );
}

/** S2S 目标 URL：字符串、长度与出站模板白名单合法性。 */
function validS2SPostbackUrl(value: unknown): boolean {
  return typeof value === "string" && value.length <= 2048 && isAllowedOutboundPostbackUrlTemplate(value);
}

function isS2SPostback(value: unknown): value is S2SPostback {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<S2SPostback>;
  if (typeof row.name !== "string" || !row.name.trim() || row.name.length > 100) return false;
  if (!validS2SPostbackUrl(row.value)) return false;
  if (row.method !== undefined && row.method !== "GET" && row.method !== "POST") return false;
  if (row.statuses !== undefined && !validPostbackStatuses(row.statuses)) return false;
  if (row.params !== undefined && !validPostbackParams(row.params)) return false;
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
          !validPostbackStatuses(row.statuses)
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

/** 组装单条请求（GET/POST 合并；POST 把 query 转 body）。 */
function finalizePostbackRequest(
  pb: S2SPostback,
  rec: ConversionRecord,
  mapping: S2SStatusMapping | undefined,
  entityType: "campaign_id" | "source_id",
  entityId?: string,
): PostbackRequest | null {
  const url = appendParams(pb.value, pb.params ?? [], rec, mapping);
  if (!url) return null;
  if (pb.method === "POST") {
    const body = url.searchParams.toString();
    url.search = "";
    return { url: url.toString(), method: "POST", body, entityType, entityId };
  }
  return { url: url.toString(), method: "GET", entityType, entityId };
}

/** Source 级投递门槛：转化类型白名单 + 最低回传金额 + s2s_statuses scope。 */
function sourcePostbackEligible(
  rec: ConversionRecord,
  source: SourceEntity,
  conversionTypes: ConversionType[],
): boolean {
  if (!sourcePostbackEnabled(rec.status, conversionTypes)) return false;
  const minPayout = Number(source.s2s_min_payout ?? 0);
  const amount = Math.max(Number(rec.revenue ?? 0), Number(rec.payout ?? 0));
  if (Number.isFinite(minPayout) && minPayout > 0 && amount < minPayout) return false;
  const scope = readSourcePostbackScope(source.s2s_statuses);
  return scope.ok && shouldSend(rec, scope.statuses);
}

function buildCampaignPostbacks(
  rows: S2SPostback[],
  rec: ConversionRecord,
  mapping: S2SStatusMapping | undefined,
  campaignId: string | undefined,
): PostbackRequest[] {
  const requests: PostbackRequest[] = [];
  for (const pb of rows) {
    if (!shouldSend(rec, pb.statuses)) continue;
    const request = finalizePostbackRequest(pb, rec, mapping, "campaign_id", campaignId);
    if (request) requests.push(request);
  }
  return requests;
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
  // #348：Source 级状态字典（{status:mapping} 的映射来源）。解析失败回落无映射（原状态）——
  // 映射只改写展示值，不承担投递门槛职责（门槛是 s2s_statuses scope，失败关路）。
  const mappingResult = parseS2SStatusMapping(source?.s2s_status_mapping);
  const statusMapping =
    mappingResult.ok && Object.keys(mappingResult.mapping).length > 0 ? mappingResult.mapping : undefined;

  // 优先级 1：campaign.s2s_postbacks（数组，可多条）
  const campaignPostbacks = parseS2SPostbacks(campaign?.s2s_postbacks);
  if (campaignPostbacks.rows.length > 0)
    // Campaign 有声明即挡掉 source：即使 scope 不匹配被全部过滤也返回空，不降级 source（语义与原实现一致）。
    return buildCampaignPostbacks(campaignPostbacks.rows, rec, statusMapping, campaign?.id);
  if (campaignPostbacks.invalidScopedTarget) return [];

  // 优先级 2：source.s2s_postback（单条 URL 模板）
  if (source?.s2s_postback && sourcePostbackEligible(rec, source, conversionTypes)) {
    const request = finalizePostbackRequest(
      { name: source.id, value: source.s2s_postback },
      rec,
      statusMapping,
      "source_id",
      source.id,
    );
    return request ? [request] : [];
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
