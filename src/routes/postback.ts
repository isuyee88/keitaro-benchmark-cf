// Postback（转化回传）端点：POST /api/postback —— M4 落真表。
// 鉴权：POSTBACK_KEY 共享密钥（header `x-postback-key`|`authorization`，用户拍板方案 A）。
// 幂等：conversions.conversion_id 唯一键；全等重放 changes=0，合法状态/金额变化原子更新。
//       归因冲突拒绝写入；有变化的出站任务随同一事务版本化，避免全等重放重复外发。
// 点击只进 AE、转化只进 D1（职责铁律，db-plan §4）；非阻塞高扇出由后端幂等承载。
import { Hono, type Context } from "hono";
import { CLICK_ATTRIBUTION_MAX_WINDOW_MS } from "../../shared/click-attribution";
import { hasControlChar } from "../lib/control-chars";
import { drainConversionContexts } from "../lib/conversion-context";
import { backfillConversionDimensions } from "../lib/conversion-dimensions-backfill";
import type { Ct3TokenPayload, Env } from "../types";
import { createCt3 } from "../lib/ct3";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";
import { resolveClickIdLookupKey } from "../../shared/click-id";
import { getClickAttribution } from "../lib/click-context-store";
import {
  normalizeCurrency,
  normalizeCurrencyOptional,
  normalizeUnique,
  parseMoneyOptional,
} from "../lib/conversion-input";
import { resolveConversionPayout, type OfferPayoutPolicy } from "../lib/offer-config";
import {
  AttributionConflictError,
  scopeConversionId,
  writePostbackConversion,
  type ConversionRecord,
} from "../lib/conversions";
import { writeCapacityCache, buildCapacityWritebackFromDb } from "../lib/capacity-cache-writeback";
import { readClickAttributionFallback } from "../lib/attribution";
import { loadRuntimeSettings } from "../lib/runtime-settings";
import { normalizePostbackStatus, postbackStatusMode } from "../lib/postback-status";
import { convertAmount, loadFxRates } from "../lib/fx-rates";
import {
  buildPostbackRequests,
  loadSourcePostback,
  type CampaignEntity,
  type SourceEntity,
} from "../lib/postback-outbound";
import { drainPostbackOutbox } from "../lib/postback-outbox";
import { batchInsertAdminLogs, postbackResultsToLogs, writeAuditLogs, type AdminLogEntry } from "../lib/admin-logs";
import { safeEqual } from "../lib/auth";
import { globalKeyMode, resolveNetworkByPostbackKey, sha256Hex } from "../lib/network-postback-key";
import { sanitizeLoggedUrl } from "../lib/outbound-url";
import { queryOne } from "../infra/db";

const ct3 = createCt3();

// #572 短引用归因竞态：点击在 302 前已发出 26 位引用，归因写入经 `waitUntil` 异步落盘（上限 5s）。
// 回传可以先于写入完成到达，此时 DO 读返回 pending —— pending 不等于非法引用。
// 入站侧在「与写入同一量级」的有界预算内重读（预算对齐点击侧 5s 写入上限），写落盘即 200；
// 预算耗尽仍 pending 才按「已发出但归因未落盘/写入失败」显式分类 422（区别于从未发出/过期）。
// 只对 pending 重试：unavailable（存储故障）立即 503 交给对端重试，expired 立即 422。
export const ATTRIBUTION_LOOKUP_RECOVERY_MS = 5000;
export const ATTRIBUTION_LOOKUP_RETRY_INTERVAL_MS = 250;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 有界预算内重读 pending 归因；返回与 getClickAttribution 同形的状态联合。 */
export async function readAttributionWithRecovery(
  env: Env,
  clickId: string,
  options: { budgetMs?: number; intervalMs?: number } = {},
): Promise<Awaited<ReturnType<typeof getClickAttribution>>> {
  const budgetMs = options.budgetMs ?? ATTRIBUTION_LOOKUP_RECOVERY_MS;
  const intervalMs = options.intervalMs ?? ATTRIBUTION_LOOKUP_RETRY_INTERVAL_MS;
  const deadline = Date.now() + budgetMs;
  let lookup = await getClickAttribution(env, clickId);
  while (lookup.status === "pending" && Date.now() < deadline) {
    await sleep(Math.min(intervalMs, Math.max(1, deadline - Date.now())));
    lookup = await getClickAttribution(env, clickId);
  }
  return lookup;
}

export const postback = new Hono<{ Bindings: Env }>();

// 回传规范载荷（与 conversions 表对齐；conversionId = 幂等事务键）
interface PostbackBody {
  clickId?: string;
  conversionId?: string;
  revenue?: number | string;
  payout?: number | string;
  cost?: number | string;
  currency?: string;
  isUnique?: boolean;
  status?: string;
  offerId?: string;
  flowId?: string;
  landingId?: string;
  sourceId?: string;
  campaignId?: string;
  createdAt?: string;
}

/** #1188 F9：update 分支保留未重传字段所需的既有金额/币种快照（预读仅用于 account 派生与出站宏）。 */
interface ExistingConversionMoneyRow {
  revenue: number | null;
  payout: number | null;
  cost: number | null;
  currency: string | null;
  account_currency: string | null;
  revenue_account: number | null;
  payout_account: number | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function firstAliasValue(params: URLSearchParams, aliases: string[]): string | undefined {
  for (const alias of aliases) {
    const value = params.get(alias)?.trim();
    if (value) return value;
  }
  return undefined;
}

function normalizedBody(
  raw: unknown,
  params: URLSearchParams,
  aliases: Record<string, string[]>,
): PostbackBody & { hasExplicitEmptyTid?: boolean } {
  const input = asRecord(raw);
  const field = (name: string, queryNames: string[] = []): unknown => {
    if (input[name] !== undefined && input[name] !== null && input[name] !== "") return input[name];
    return firstAliasValue(params, [name, ...queryNames]);
  };
  const rawTidKeys = ["conversionId", "conversion_id", ...(aliases.tid ?? [])];
  const hasExplicitEmptyTid =
    (typeof input.conversionId === "string" && input.conversionId.trim() === "") ||
    rawTidKeys.some((k) => {
      const v = params.get(k);
      return v !== null && v.trim() === "";
    });
  return {
    clickId: field("clickId", ["click_id", ...(aliases.subid ?? [])]) as string | undefined,
    conversionId: field("conversionId", ["conversion_id", ...(aliases.tid ?? [])]) as string | undefined,
    hasExplicitEmptyTid,
    status: field("status", aliases.status ?? []) as string | undefined,
    revenue: field("revenue") as string | number | undefined,
    payout: field("payout", aliases.payout ?? []) as string | number | undefined,
    cost: field("cost") as number | string | undefined,
    currency: field("currency") as string | undefined,
    isUnique: input.isUnique as boolean | undefined,
    offerId: input.offerId as string | undefined,
    flowId: input.flowId as string | undefined,
    landingId: input.landingId as string | undefined,
    sourceId: input.sourceId as string | undefined,
    campaignId: input.campaignId as string | undefined,
    createdAt: field("createdAt", ["created_at", ...(aliases.date ?? [])]) as string | undefined,
  };
}

function normalizeConversionDate(value: unknown): string | null | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") return null;
  // Affiliate templates commonly send a compact `YYYYMMDD` date. It is not a critical field:
  // when the network omits it entirely, the INSERT keeps its receipt-time COALESCE default.
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (compact) {
    const year = Number(compact[1]);
    const month = Number(compact[2]);
    const day = Number(compact[3]);
    const calendarDate = new Date(Date.UTC(year, month - 1, day));
    if (
      calendarDate.getUTCFullYear() !== year ||
      calendarDate.getUTCMonth() !== month - 1 ||
      calendarDate.getUTCDate() !== day
    )
      return null;
    return calendarDate.toISOString();
  }
  if (
    value.length > 64 ||
    !/^\d{4}-\d{2}-\d{2}(?:[T ](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(value)
  ) {
    return null;
  }
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day
  ) {
    return null;
  }
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const date = new Date(hasTimezone ? value : `${value}Z`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** 入站回传 URL：保留完整 origin/path/query（密钥类参数值遮蔽），便于按 tid/subid 追溯。 */
function redactInboundPostbackUrl(url: URL): string {
  return sanitizeLoggedUrl(url);
}

/** 金额/币种校验与批量导入共用（conversion-input.ts），避免两套口径漂移。 */
async function handlePostback(c: Context<{ Bindings: Env }>) {
  const env = c.env;
  const method = c.req.method;
  // 联盟 URL 校验常用 GET/HEAD/OPTIONS；不写转化但保持 200，避免被平台判定不可用。
  if (method === "HEAD" || method === "OPTIONS") return c.body(null, 200);
  const requestUrl = new URL(c.req.url);
  const redactedUrl = redactInboundPostbackUrl(requestUrl);
  const headerKey = c.req.header("x-postback-key") || c.req.header("authorization");
  const queryKey = headerKey ? null : requestUrl.searchParams.get("key");
  const auth = headerKey || queryKey;

  const sourceIp =
    c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

  const recordInboundLog = async (
    entry: Omit<AdminLogEntry, "category" | "method" | "url"> & { metadataObj?: Record<string, unknown> },
  ): Promise<void> => {
    const { metadataObj, ...rest } = entry;
    await writeAuditLogs(c, [
      {
        ...rest,
        category: "postback",
        method,
        url: redactedUrl,
        metadata: JSON.stringify({
          direction: "inbound",
          source_ip: sourceIp,
          ...(metadataObj ?? {}),
        }),
      },
    ]);
  };

  /**
   * 联盟平台校验/回调兼容契约：客户端鉴权、参数校验、限流、归因不匹配等均默认返回 HTTP 200，
   * 在响应体（ok=false, status=<逻辑状态码>, error, message）明确说明原因，同时全量写入系统日志，
   * 避免联盟平台因非 200 拒绝保存回传地址或进入校验死循环。
   */
  const rejectWith200 = async (
    logicalStatus: number,
    error: string,
    message: string,
    extraMeta?: Record<string, unknown>,
    entity?: { entityType?: string; entityId?: string },
  ) => {
    await recordInboundLog({
      action: "inbound_rejected",
      status: logicalStatus,
      error,
      entityType: entity?.entityType,
      entityId: entity?.entityId,
      metadataObj: {
        http_status: 200,
        logical_status: logicalStatus,
        recorded: false,
        // 返回 HTTP 200 后联盟平台通常不会自动重发：必须能看出这条转化未入账。
        retryable: false,
        message,
        ...(extraMeta ?? {}),
      },
    });
    // HTTP 与响应体 status 都保持 200（联盟 URL 校验常直接检查响应体 status）；
    // 具体失败原因只放在 error/message（日志仍记录 logical status），响应体不再返回 4xx 数字。
    return c.json({ ok: false, status: 200, error, message }, 200);
  };

  const failServer = async (
    httpStatus: 502 | 503,
    error: string,
    extraMeta?: Record<string, unknown>,
    entity?: { entityType?: string; entityId?: string },
  ) => {
    await recordInboundLog({
      action: "inbound_error",
      status: httpStatus,
      error,
      entityType: entity?.entityType,
      entityId: entity?.entityId,
      metadataObj: {
        http_status: httpStatus,
        logical_status: httpStatus,
        recorded: false,
        // 5xx 保留给联盟平台重试。
        retryable: true,
        ...(extraMeta ?? {}),
      },
    });
    return c.json({ ok: false, status: httpStatus, error }, httpStatus);
  };

  // 0) 限流护栏：#666 A4 按「密钥摘要 + 来源 IP」分桶，同 IP 下不同联盟密钥各自独立配额，
  //    无密钥请求按 `postback:anon:${sourceIp}` 分桶；摘要截断 12 位 hex，避免明文密钥进入日志/键名。
  //    返回 HTTP 200 + Retry-After + 响应体提示（不写转化），同时记录系统日志。
  const keyHash = auth ? (await sha256Hex(auth)).slice(0, 12) : "anon";
  const rl = await env.POSTBACK_RATE_LIMITER.limit({ key: `postback:${keyHash}:${sourceIp}` });
  if (!rl.success) {
    c.header("Retry-After", "60");
    return rejectWith200(429, "rate limited", "Rate limit exceeded; postback was not recorded.", {
      key_hash: keyHash,
    });
  }

  // 1) 回传密钥鉴权（失败默认返回 HTTP 200 + 文字提示，不写转化）。
  //    #666 A2：优先按 Network 密钥（npk_ 前缀，摘要点查）；否则回落全局 POSTBACK_KEY。
  if (!auth) {
    return rejectWith200(
      401,
      "missing postback key",
      "Missing postback key (provide via x-postback-key header, authorization header, or ?key= query parameter).",
    );
  }
  // ?key= 会让密钥进入联盟侧/代理日志：仍兼容，但每次使用都告警计数，供下线评估。
  if (queryKey) console.warn("[postback] deprecated query key used");
  let authNetworkId: string | null = null;
  let networkKey: Awaited<ReturnType<typeof resolveNetworkByPostbackKey>>;
  try {
    networkKey = await resolveNetworkByPostbackKey(env.DB, auth);
  } catch {
    return failServer(503, "postback auth unavailable");
  }
  if (networkKey) {
    if (networkKey.status !== "active") {
      return rejectWith200(
        401,
        "inactive network postback key",
        "The network postback key is inactive or revoked.",
        { network_id: networkKey.networkId },
        { entityType: "network_id", entityId: networkKey.networkId },
      );
    }
    authNetworkId = networkKey.networkId;
  } else {
    // #666 A1：常量时间比较（safeEqual）——避免 `!==` 造成逐字符时序侧信道。
    if (!safeEqual(auth, env.POSTBACK_KEY)) {
      return rejectWith200(401, "invalid postback key", "Invalid postback key; postback was not recorded.");
    }
    const mode = globalKeyMode(env.POSTBACK_GLOBAL_KEY_MODE);
    if (mode === "deny") {
      return rejectWith200(
        401,
        "global postback key disabled",
        "Global postback key is disabled; please use a network-specific postback key.",
      );
    }
    if (mode === "warn") console.warn("[postback] global key used", { via: queryKey ? "query" : "header" });
  }

  const authEntity = authNetworkId ? { entityType: "network_id", entityId: authNetworkId } : undefined;

  // 2) body 读取：尽量解析；格式/Content-Type 异常不阻断参数读取（query/form/JSON 均可）。
  const runtime = await loadRuntimeSettings(env);
  const aliasConfig = runtime.postbackAliases as unknown as Record<string, string[]>;
  let rawBody: unknown;
  const queryParams = new URLSearchParams(requestUrl.search);
  let params = queryParams;
  if (method !== "GET") {
    try {
      const contentType = (c.req.header("content-type") ?? "").toLowerCase();
      const text = (await c.req.text()).trim();
      if (text.length > 0) {
        if (contentType.includes("application/json")) {
          try {
            rawBody = JSON.parse(text);
          } catch {
            rawBody = undefined;
          }
        } else if (contentType.includes("application/x-www-form-urlencoded")) {
          params = new URLSearchParams(text);
          for (const [key, value] of queryParams) params.append(key, value);
        } else {
          // 兼容无 Content-Type 或 text/plain 的联盟回调：先尝试 JSON，再按表单/query 处理。
          try {
            rawBody = JSON.parse(text);
          } catch {
            params = new URLSearchParams(text);
            for (const [key, value] of queryParams) params.append(key, value);
          }
        }
      }
    } catch {
      /* 读取失败时继续使用 query 参数，不阻断联盟 URL 校验。 */
    }
  }
  if (rawBody !== undefined && (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody))) {
    rawBody = undefined;
  }
  const body = normalizedBody(rawBody, params, aliasConfig);
  const attributionFields = ["campaignId", "offerId", "flowId", "landingId", "sourceId"] as const;
  for (const key of attributionFields) {
    const raw = (body as unknown as Record<string, unknown>)[key];
    if (raw === undefined) continue;
    const value =
      typeof raw === "string" ? raw.trim() : typeof raw === "number" && Number.isFinite(raw) ? String(raw) : "";
    if (!value || value.length > 128 || hasControlChar(value)) {
      delete (body as unknown as Record<string, unknown>)[key];
    } else {
      (body as unknown as Record<string, unknown>)[key] = value;
    }
  }
  const statusResult = normalizePostbackStatus(body.status, params, runtime.conversionTypes);
  const rawStatus = typeof body.status === "string" ? body.status.trim() : undefined;
  const normalizedStatus = statusResult.ok
    ? statusResult
    : {
        ok: true as const,
        status: rawStatus || undefined,
        statusRaw: rawStatus || undefined,
        recognized: false,
      };
  if (typeof body.clickId !== "string" || body.clickId.length === 0 || body.clickId.length > 2048) {
    return rejectWith200(
      400,
      "missing clickId",
      "Missing or invalid Sub ID / clickId parameter; postback endpoint is reachable, conversion not recorded.",
      { conversion_id: body.conversionId ?? null, status_raw: normalizedStatus.statusRaw ?? null },
      authEntity,
    );
  }
  if (typeof body.conversionId === "string" && body.conversionId.trim().length > 0) {
    body.conversionId = body.conversionId.trim();
    if (body.conversionId.length > 512) {
      body.conversionId = `tid:${(await sha256Hex(body.conversionId)).slice(0, 64)}`;
    }
  } else {
    // 缺省 tid 或显式 tid= 时暂占位，待 clickId/status 解析完成后按 subid+status 派生稳定键。
    body.conversionId = "";
  }
  const createdAt = normalizeConversionDate(body.createdAt) ?? undefined;
  // 金额是核心入账事实：非法金额仍提示并不落库；其余字段尽量宽松。
  // #1188 F9：显式区分「字段未出现」与「显式 0/空」——absent 在 update 分支保留旧值，首插走默认。
  const revenueInput = parseMoneyOptional(body.revenue);
  const payoutInput = parseMoneyOptional(body.payout);
  const costInput = parseMoneyOptional(body.cost);
  if (revenueInput.value === null || payoutInput.value === null || costInput.value === null) {
    return rejectWith200(
      400,
      "revenue/payout/cost must be finite numbers within ±1e12",
      "revenue/payout/cost must be finite numbers within ±1e12.",
      { click_id: body.clickId.slice(0, 256), conversion_id: body.conversionId },
      authEntity,
    );
  }
  const revenue = revenueInput.value ?? 0;
  const payout = payoutInput.value ?? 0;
  const cost = costInput.value ?? 0;
  const currencyInput = normalizeCurrencyOptional(body.currency);
  const defaultCurrency = normalizeCurrency(runtime.main.currency) ?? "USD";
  // 非法显式币种保持既有宽松回落；但 update 分支不拿它覆盖旧的有效币种（见 currencyPresent）。
  const explicitCurrency = typeof currencyInput.value === "string" ? currencyInput.value : null;
  const currency = explicitCurrency ?? defaultCurrency;
  const normalizedUnique = normalizeUnique(body.isUnique);
  const isUniqueRaw: unknown = body.isUnique;
  const isUniqueBlank =
    isUniqueRaw === undefined || isUniqueRaw === null || (typeof isUniqueRaw === "string" && isUniqueRaw.trim() === "");
  const isUniquePresent = !isUniqueBlank && normalizedUnique !== null;
  const isUnique = normalizedUnique === true;

  // 3) Sub ID / clickId 归因键阶梯（#UnifiedClickId，回传全格式在线）。
  // 只要 clickId 确实能解析到已记录的点击即可入账；不再用归因窗口/额外归属校验丢弃延迟转化。
  const clickKey = resolveClickIdLookupKey(body.clickId) ?? decodeOutboundSubIdToUuid(body.clickId);
  let clickPayload: Ct3TokenPayload | null;
  if (clickKey) {
    let lookup = await getClickAttribution(env, clickKey);
    if (lookup.status === "unavailable") {
      return failServer(503, "attribution storage unavailable", { click_id: body.clickId.slice(0, 256) }, authEntity);
    }
    if (lookup.status === "pending") lookup = await readAttributionWithRecovery(env, clickKey);
    if (lookup.status === "unavailable") {
      return failServer(503, "attribution storage unavailable", { click_id: body.clickId.slice(0, 256) }, authEntity);
    }
    if (lookup.status === "expired") {
      const fallback = await readClickAttributionFallback(env.DB, clickKey);
      if (fallback.status === "unavailable") {
        return failServer(503, "attribution storage unavailable", { click_id: body.clickId.slice(0, 256) }, authEntity);
      }
      if (fallback.status === "missing") {
        return rejectWith200(
          422,
          "attribution_context_expired",
          "Click attribution context has expired; conversion not recorded.",
          { click_id: body.clickId.slice(0, 256), conversion_id: body.conversionId },
          authEntity,
        );
      }
      clickPayload = {
        clickId: clickKey,
        campaignId: fallback.record.campaignId,
        offerId: fallback.record.offerId,
        flowId: fallback.record.flowId,
        landingId: fallback.record.landingId,
        variant: "",
        sourceId: fallback.record.sourceId,
        issuedAt: fallback.record.clickAt,
        attributionLocked: true,
      };
    } else {
      if (lookup.status !== "captured") {
        const error =
          lookup.status === "pending"
            ? "attribution_pending_after_recovery"
            : "invalid_click_token_or_outside_attribution_window";
        return rejectWith200(
          422,
          error,
          lookup.status === "pending"
            ? "Click attribution is still pending after recovery window; conversion not recorded."
            : "Click ID was not found or is outside the attribution window; conversion not recorded.",
          { click_id: body.clickId.slice(0, 256), conversion_id: body.conversionId },
          authEntity,
        );
      }
      const record = lookup.record;
      clickPayload = {
        clickId: clickKey,
        campaignId: record.campaignId,
        offerId: record.offerId,
        flowId: record.flowId,
        landingId: record.landingId,
        variant: "",
        sourceId: record.sourceId,
        issuedAt: record.capturedAt,
        attributionLocked: true,
      };
    }
  } else {
    clickPayload = await ct3.verify(
      body.clickId,
      env.CLICK_TOKEN_SECRET,
      env.CLICK_TOKEN_SECRET_PREVIOUS,
      CLICK_ATTRIBUTION_MAX_WINDOW_MS,
    );
    if (!clickPayload) {
      return rejectWith200(
        422,
        "invalid_click_token_or_outside_attribution_window",
        "Invalid click token or outside attribution window; conversion not recorded.",
        { click_id: body.clickId.slice(0, 256), conversion_id: body.conversionId },
        authEntity,
      );
    }
  }
  const campaignEntity = clickPayload.campaignId
    ? { entityType: "campaign_id", entityId: clickPayload.campaignId }
    : authEntity;

  // #1188 P0-1：status 缺失或未命中配置/训练类型时，按 POSTBACK_STATUS_MODE 决定忽略（默认）或允许。
  // 无论何种结果均返回 HTTP 200 并写入完整入站日志（含 payout/revenue/url 等，便于追溯）。
  const statusMode = postbackStatusMode(env.POSTBACK_STATUS_MODE);
  if (!normalizedStatus.recognized && statusMode !== "allow") {
    const reason = normalizedStatus.status === undefined ? "missing_status" : "unsupported_status";
    await recordInboundLog({
      action: "ignored",
      status: 200,
      error: reason,
      entityType: campaignEntity?.entityType,
      entityId: campaignEntity?.entityId,
      metadataObj: {
        http_status: 200,
        logical_status: 202,
        recorded: false,
        retryable: false,
        reason,
        status_raw: normalizedStatus.statusRaw ?? null,
        mode: statusMode,
        conversion_id: body.conversionId,
        click_id: body.clickId.slice(0, 256),
        payout: payout ?? null,
        revenue: revenue ?? null,
        currency: currency ?? null,
      },
    });
    if (statusMode === "warn") {
      console.warn("[postback] ignored untrained status", {
        reason,
        statusRaw: normalizedStatus.statusRaw ?? null,
        conversionId: body.conversionId,
      });
    }
    return c.json(
      {
        ok: true,
        status: 200,
        ignored: reason,
        message:
          reason === "missing_status"
            ? "Postback received but ignored because status parameter is missing."
            : `Postback received but ignored because status '${normalizedStatus.statusRaw ?? ""}' is not configured.`,
      },
      200,
    );
  }

  // #1188 F2：当允许缺省 tid 时，按 clickId + 规范 status 派生稳定键（Keitaro 同 subid 覆写语义）。
  if (!body.conversionId) {
    const statusKey = (normalizedStatus.status ?? "unknown").trim().toLowerCase() || "unknown";
    const derived = `auto:${clickPayload.clickId}:${statusKey}`;
    body.conversionId =
      derived.length <= 128
        ? derived
        : `auto:${(await sha256Hex(`${clickPayload.clickId}:${statusKey}`)).slice(0, 40)}`;
  }

  // 4) 以 tid 幂等写入：相同 payload 不变更；新 payload 更新原转化。
  //    + conversion_attribution upsert（click_id 主键，派生读模型）。
  //    冗余快照优先用 postback body 显式字段，缺失回落 ct3 token 的引用位（无需回查 AE）。
  //    状态按 Settings → Conversion types 归一（如 approved → sale）；未命中保留原值。
  const networkScope = authNetworkId ? `network:${authNetworkId}` : "global";
  const persistedConversionId = scopeConversionId(body.conversionId, networkScope);
  const rec: ConversionRecord = {
    conversionId: persistedConversionId,
    rawTid: body.conversionId,
    clickId: clickPayload.clickId,
    campaignId: clickPayload.campaignId || body.campaignId,
    offerId: clickPayload.offerId || body.offerId,
    flowId: clickPayload.flowId || body.flowId,
    landingId: clickPayload.landingId || body.landingId,
    sourceId: clickPayload.sourceId || body.sourceId,
    revenue,
    payout,
    cost,
    currency,
    networkScope,
    isUnique,
    status: normalizedStatus.status,
    statusRaw: normalizedStatus.statusRaw,
    createdAt,
    clickDatetime: clickPayload.issuedAt,
  };
  let campaign: CampaignEntity | null;
  let source: SourceEntity | null;
  // #1188 F9：只要有金额/币种未在报文中出现，就读一次既有行快照，用于保留值的 account 派生与出站宏；
  // 真正「不覆盖旧值」由写层 SQL 的 CASE 分支原子完成（避免预读-写入竞态把旧值写回）。
  const needsExistingConversion =
    !revenueInput.present || !payoutInput.present || !costInput.present || explicitCurrency === null;
  // #290：归因 Offer 的结算策略行（payout/payout_type/payout_auto/currency）。
  // 入账路径非点击热路径（每转化一次 D1 读，与 campaign/source 查询同批并行）；offer 缺失/归档
  // → null → 请求参数原样入账（现行为）。
  let offerPolicy: OfferPayoutPolicy | null = null;
  try {
    const [campaignResult, sourceResult, offerResult, existingConversion] = await Promise.all([
      rec.campaignId
        ? queryOne<CampaignEntity>(env.DB, "SELECT id, s2s_postbacks FROM campaigns WHERE id = ?", [rec.campaignId])
        : Promise.resolve(null),
      rec.sourceId ? loadSourcePostback(env.DB, rec.sourceId) : Promise.resolve(null),
      rec.offerId
        ? queryOne<{
            payout: number | null;
            currency: string | null;
            payout_type: string | null;
            payout_auto: number | null;
          }>(
            env.DB,
            "SELECT payout, currency, payout_type, payout_auto FROM offers WHERE id = ? AND archived_at IS NULL",
            [rec.offerId],
          )
        : Promise.resolve(null),
      needsExistingConversion
        ? queryOne<ExistingConversionMoneyRow>(
            env.DB,
            `SELECT revenue, payout, cost, currency, account_currency, revenue_account, payout_account
               FROM conversions WHERE conversion_id = ?`,
            // #1188 F9 review：读取键必须与 upsert 的 ON CONFLICT(conversion_id) 完全一致
            // （conversions 的 idx_conversions_cid 是全局唯一索引）。带 network_scope 过滤会在
            // 「跨 scope 复用同一 conversion_id」时漏读实际将被更新的行，导致金额被 SQL 保住、
            // 但 account 列与出站宏按默认 0/USD 重算。
            [persistedConversionId],
          )
        : Promise.resolve(null),
    ]);
    campaign = campaignResult;
    source = sourceResult;
    if (offerResult && (offerResult.payout_type === "CPA" || offerResult.payout_type === "CPC")) {
      offerPolicy = {
        payout: typeof offerResult.payout === "number" ? offerResult.payout : null,
        currency: typeof offerResult.currency === "string" && offerResult.currency ? offerResult.currency : null,
        payoutType: offerResult.payout_type,
        payoutAuto: Number(offerResult.payout_auto) === 1,
      };
    }
    // #1188 F9：未重传字段沿用既有值；首次写入仍走默认 0 / 运行时币种。
    const fixedPolicy = offerPolicy && offerPolicy.payoutType !== null && !offerPolicy.payoutAuto ? offerPolicy : null;
    const policyPayoutPresent = fixedPolicy !== null && fixedPolicy.payout !== null;
    const policyCurrencyPresent = fixedPolicy !== null && fixedPolicy.currency !== null;
    const payoutPresent = payoutInput.present || policyPayoutPresent;
    const currencyPresent = explicitCurrency !== null || policyCurrencyPresent;
    // #290：结算策略消费——payout/currency 默认值按 Offer 配置裁决（Keitaro creating-offer 口径，
    // 见 resolveConversionPayout）；落库与出站 S2S（buildPostbackRequests 的 {payout}/{currency} 宏）
    // 共用同一裁决值，保证内外一致。fixed 策略视为「已提供」来源（不受 F9 保留旧值影响）。
    const settled = resolveConversionPayout(offerPolicy, { payout, currency });
    const existingRevenue = existingConversion ? Number(existingConversion.revenue ?? 0) : null;
    const existingPayout = existingConversion ? Number(existingConversion.payout ?? 0) : null;
    const existingCost = existingConversion ? Number(existingConversion.cost ?? 0) : null;
    const existingCurrency =
      existingConversion && typeof existingConversion.currency === "string" && existingConversion.currency
        ? existingConversion.currency
        : null;
    const effectiveRevenue = revenueInput.present ? revenue : (existingRevenue ?? 0);
    const effectivePayout = payoutPresent ? settled.payout : (existingPayout ?? 0);
    const effectiveCost = costInput.present ? cost : (existingCost ?? 0);
    const effectiveCurrency = currencyPresent ? (settled.currency ?? currency) : (existingCurrency ?? defaultCurrency);
    rec.revenue = effectiveRevenue;
    rec.payout = effectivePayout;
    rec.cost = effectiveCost;
    rec.currency = effectiveCurrency;

    // #1188 F3：双写原币与账户币种换算值（当汇率存在时写入 revenue_account / payout_account；
    // 缺失汇率保持 null，不静默混算，保持负值扣回兼容）。
    // #1188 F9：account 列是金额/币种的派生值——仅本次出现金额/币种或账户币种变化时重算，
    // 状态-only 重发保留旧 account 值（不因汇率漂移改写，也不额外 bump outbound_version）。
    const accountCurrency = (runtime.main.currency || "USD").toUpperCase();
    rec.accountCurrency = accountCurrency;
    const sourceCurrency = (effectiveCurrency || "USD").toUpperCase();
    const existingAccountCurrency =
      existingConversion && typeof existingConversion.account_currency === "string"
        ? existingConversion.account_currency.toUpperCase()
        : null;
    const accountCurrencyChanged = existingAccountCurrency !== accountCurrency;
    const revenueAccountPresent = revenueInput.present || currencyPresent || accountCurrencyChanged;
    const payoutAccountPresent = payoutPresent || currencyPresent || accountCurrencyChanged;
    let revenueAccount: number | null = existingConversion?.revenue_account ?? null;
    let payoutAccount: number | null = existingConversion?.payout_account ?? null;
    if (revenueAccountPresent || payoutAccountPresent) {
      if (sourceCurrency === accountCurrency) {
        revenueAccount = effectiveRevenue;
        payoutAccount = effectivePayout;
      } else {
        const { rates } = await loadFxRates(env);
        const revConv = convertAmount(effectiveRevenue, sourceCurrency, accountCurrency, rates);
        const payConv = convertAmount(effectivePayout, sourceCurrency, accountCurrency, rates);
        revenueAccount = revConv.ok ? revConv.amount : null;
        payoutAccount = payConv.ok ? payConv.amount : null;
      }
    }
    rec.revenueAccount = revenueAccount;
    rec.payoutAccount = payoutAccount;
    rec.present = {
      revenue: revenueInput.present,
      payout: payoutPresent,
      cost: costInput.present,
      currency: currencyPresent,
      revenueAccount: revenueAccountPresent,
      payoutAccount: payoutAccountPresent,
      isUnique: isUniquePresent,
    };
  } catch {
    return failServer(
      503,
      "outbound configuration lookup unavailable",
      { click_id: clickPayload.clickId, conversion_id: body.conversionId },
      campaignEntity,
    );
  }
  const requests = buildPostbackRequests(rec, campaign, source, null, runtime.conversionTypes);
  const destinationUrls = requests.map((request) => sanitizeLoggedUrl(request.url));

  try {
    const { inserted, changes, attribution, transitionRejected, currentStatus } = await writePostbackConversion(
      env.DB,
      rec,
      requests,
      runtime.conversionTypes,
    );
    // #666-B/缓存收敛 方案 A：转化写 D1 计数成功后，把最新计数同步写回容量缓存键（write-through）。
    // fire-and-forget（不 await）；失败静默——命中即读到实时计数，先读缓存不再冷读 D1。
    if ((inserted || changes > 0) && rec.offerId) {
      try {
        const snap = await buildCapacityWritebackFromDb(env.DB, rec.offerId, rec);
        if (snap) {
          const task = writeCapacityCache(env, rec.offerId, snap, new URL(c.req.url).origin).catch(() => {});
          try {
            c.executionCtx.waitUntil(task);
          } catch {
            /* app.request 测试无 executionCtx */
          }
        }
      } catch {
        /* 写回不影响转化提交 */
      }
    }
    if (transitionRejected) {
      return rejectWith200(
        400,
        `illegal conversion status transition: ${currentStatus} -> ${rec.status}`,
        `Illegal conversion status transition: ${currentStatus} -> ${rec.status}.`,
        {
          click_id: rec.clickId,
          conversion_id: body.conversionId,
          current_status: currentStatus,
          next_status: rec.status,
        },
        campaignEntity,
      );
    }

    await recordInboundLog({
      action: "inbound_ok",
      status: 200,
      entityType: rec.campaignId ? "campaign_id" : authEntity?.entityType,
      entityId: rec.campaignId || authEntity?.entityId,
      metadataObj: {
        http_status: 200,
        logical_status: 200,
        recorded: true,
        retryable: false,
        click_id: clickPayload.clickId,
        conversion_id: body.conversionId,
        destination_urls: destinationUrls,
        status: rec.status ?? null,
        status_raw: rec.statusRaw ?? null,
        payout: rec.payout ?? null,
        revenue: rec.revenue ?? null,
        currency: rec.currency ?? null,
        inserted,
        changes,
        attribution,
      },
    });

    const deliver = async () => {
      try {
        const drained = await drainPostbackOutbox(env.DB, {
          conversionId: rec.conversionId,
          maxItems: 3,
          timeoutMs: Math.min(runtime.main.s2sTimeoutSeconds * 1000, 5000),
          budgetMs: 10000,
        });
        const logs = postbackResultsToLogs(drained.results);
        if (logs.length > 0) await batchInsertAdminLogs(env.DB, logs);
      } catch {
        console.warn({ event: "postback_async_delivery_failed" });
      }
    };
    try {
      c.executionCtx.waitUntil(deliver());
      c.executionCtx.waitUntil(
        drainConversionContexts(env, {
          limit: 1,
          campaignId: rec.campaignId,
          clickId: rec.clickId,
          allowCollectingData: runtime.privacy.allowCollectingData && runtime.privacySnapshotConfirmed === true,
        }).catch(() => {
          console.warn({ event: "conversion-context", error: "resolution-unavailable" });
        }),
      );
      // AE 兜底回填：无论 CLICK_CONTEXT_DO 是否捕获，都尝试直接从 Analytics Engine 补齐维度列。
      c.executionCtx.waitUntil(
        backfillConversionDimensions(env, { conversionId: rec.conversionId }).catch((error: unknown) => {
          console.warn({ event: "conversion-dimensions-backfill", error: String(error) });
        }),
      );
    } catch {
      /* Unit/non-Worker adapter: Cron owns delivery. */
    }

    return c.json({
      ok: true,
      status: 200,
      meta: {
        conversionId: body.conversionId,
        clickId: clickPayload.clickId,
        campaignId: rec.campaignId,
        inserted,
        changes, // 1=新落库；0=幂等命中
        attribution, // updated=归因已写；skipped=缺归因或状态变更未接受；写入失败则整批回滚并返回错误。
      },
    });
  } catch (e: unknown) {
    if (e instanceof AttributionConflictError) {
      return rejectWith200(
        409,
        "conversion attribution conflict",
        "Conversion attribution conflict: this conversion belongs to a different click.",
        { click_id: rec.clickId, conversion_id: body.conversionId },
        campaignEntity,
      );
    }
    // D1 写失败 → 502（5xx 语义，可重试）；不把写入异常伪装成 2xx
    return failServer(
      502,
      "conversion write unavailable",
      { click_id: rec.clickId, conversion_id: body.conversionId },
      campaignEntity,
    );
  }
}

// 联盟侧 URL 校验可能带尾斜杠或探测 HEAD/OPTIONS；两种路径都返回 200。
postback.on(["GET", "POST", "HEAD"], "/", handlePostback);
postback.on(["GET", "POST", "HEAD"], "/*", handlePostback);
postback.options("*", (c) => c.body(null, 200));
