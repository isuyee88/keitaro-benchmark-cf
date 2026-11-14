// postback-outbound.ts —— 转化出站引擎（#137 P1）
// 转化入库后仅按显式 campaign.s2s_postbacks / source.s2s_postback 触发出站 fetch。
// Network postback_url 是联盟回调入口备注，offer_parameters 只用于 Offer 点击出站。
// M7 同步简化：postback 路由内直接 fetch + 可配超时（默认 5s），失败不回滚转化（502 让上游重试）。
// M7+ 异步队列：Queues or DO Alarms 改造，加指数退避重试。
import type { ConversionRecord } from "./conversions";
import { isAllowedOutboundPostbackUrlTemplate, MAX_POSTBACK_TARGETS } from "./outbound-url";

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
  // #295：Send only statuses——JSON 数组字符串（如 ["sale"]）；NULL/空/未设置 = 全发。
  s2s_postback_statuses?: string | null;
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

/** 占位符替换（Keitaro 核心 8 占位符）。
 * 占位符格式：{click_id}/{conversion_id}/{revenue}/{payout}/{cost}/{status}/{offer_id}/{campaign_id}
 * 缺失值替换为空串；URL 中的值按 component 编码，参数值交给 URLSearchParams 编码。
 */
function replacePlaceholders(template: string, rec: ConversionRecord, encode = false): string {
  const values: Record<string, string> = {
    click_id: rec.clickId || "",
    conversion_id: rec.conversionId || "",
    revenue: rec.revenue !== undefined ? String(rec.revenue) : "",
    payout: rec.payout !== undefined ? String(rec.payout) : "",
    cost: rec.cost !== undefined ? String(rec.cost) : "",
    status: rec.status || "",
    offer_id: rec.offerId || "",
    campaign_id: rec.campaignId || "",
  };
  return template.replace(
    /\{(click_id|conversion_id|revenue|payout|cost|status|offer_id|campaign_id)\}/gi,
    (_, key: string) => {
      const value = values[key.toLowerCase()] ?? "";
      return encode ? encodeURIComponent(value) : value;
    },
  );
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
      row.statuses.length > 7 ||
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
function parseS2SPostbacks(json: string | null | undefined): S2SPostback[] {
  if (!json) return [];
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr.filter(isS2SPostback).slice(0, MAX_POSTBACK_TARGETS) : [];
  } catch {
    return [];
  }
}

function appendParams(
  template: string,
  params: Array<{ name: string; value: string }>,
  rec: ConversionRecord,
): URL | null {
  const resolved = replacePlaceholders(template, rec, true);
  if (!isAllowedOutboundPostbackUrlTemplate(resolved)) return null;
  const url = new URL(resolved);
  for (const param of params) url.searchParams.append(param.name, replacePlaceholders(param.value, rec));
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

/** #295：source 列级 Send only statuses 解析。
 * 非法值（非 JSON/非数组/超 7 项/非字符串项）一律视为 undefined=全发：
 * campaign 行级非法是丢弃该行（isS2SPostback 过滤，该出站目标消失）；source 是
 * 整列单条配置，没有「丢弃行」的中间态，且存量行为就是无过滤全发——脏值只可能
 * 来自绕过 sourceSchema 的直写 DB，回退全发保持旧行为，不静默掐断已配置的回传。
 * （写入口 sourceSchema 会拒绝非法值，这里只兜运行时读到的历史/直写数据。）
 */
function parseSourceStatuses(json: string | null | undefined): string[] | undefined {
  if (!json) return undefined;
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr) || arr.length > 7 || arr.length === 0 || arr.some((s) => typeof s !== "string")) {
      return undefined;
    }
    return arr as string[];
  } catch {
    return undefined;
  }
}

/** 构建显式 postback 请求数组（优先级：campaign > source）。
 * - campaign.s2s_postbacks 非空 → 只发 campaign 级
 * - campaign 无则降级 source.s2s_postback（#295：source.s2s_postback_statuses 过滤，空=全发）
 * - Network 兼容参数仅供旧调用方传入，绝不建立出站请求。
 */
export function buildPostbackRequests(
  rec: ConversionRecord,
  campaign: CampaignEntity | null,
  source: SourceEntity | null,
  _network: NetworkEntity | null = null,
): PostbackRequest[] {
  const requests: PostbackRequest[] = [];

  // 优先级 1：campaign.s2s_postbacks（数组，可多条）
  const campaignPostbacks = parseS2SPostbacks(campaign?.s2s_postbacks);
  if (campaignPostbacks.length > 0) {
    for (const pb of campaignPostbacks) {
      if (!shouldSend(rec, pb.statuses)) continue;
      const method = pb.method === "POST" ? "POST" : "GET";
      const url = appendParams(pb.value, pb.params ?? [], rec);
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

  // 优先级 2：source.s2s_postback（单条 URL 模板）
  if (source?.s2s_postback) {
    // #295：source 列级 Send only statuses——复用 campaign 行级 shouldSend 语义（空=全发）。
    if (shouldSend(rec, parseSourceStatuses(source.s2s_postback_statuses))) {
      const url = appendParams(source.s2s_postback, [], rec);
      if (url) requests.push({ url: url.toString(), method: "GET", entityType: "source_id", entityId: source.id });
    }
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
