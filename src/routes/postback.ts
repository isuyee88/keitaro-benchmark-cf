// Postback（转化回传）端点：POST /api/postback —— M4 落真表。
// 鉴权：POSTBACK_KEY 共享密钥（header `x-postback-key`|`authorization`，用户拍板方案 A）。
// 幂等：conversions.conversion_id 唯一键；全等重放 changes=0，合法状态/金额变化原子更新。
//       归因冲突拒绝写入；有变化的出站任务随同一事务版本化，避免全等重放重复外发。
// 点击只进 AE、转化只进 D1（职责铁律，db-plan §4）；非阻塞高扇出由后端幂等承载。
import { Hono } from "hono";
import { drainConversionContexts } from "../lib/conversion-context";
import { backfillConversionDimensions } from "../lib/conversion-dimensions-backfill";
import type { Ct3TokenPayload, Env } from "../types";
import { createCt3 } from "../lib/ct3";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";
import { resolveClickIdLookupKey } from "../../shared/click-id";
import { getClickAttribution } from "../lib/click-context-store";
import { normalizeCurrency, parseMoney } from "../lib/conversion-input";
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
import { batchInsertAdminLogs, postbackResultsToLogs } from "../lib/admin-logs";
import { safeEqual } from "../lib/auth";
import { globalKeyMode, resolveNetworkByPostbackKey, sha256Hex } from "../lib/network-postback-key";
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

/** 金额/币种校验与批量导入共用（conversion-input.ts），避免两套口径漂移。 */
postback.on(["GET", "POST"], "/", async (c) => {
  const env = c.env;
  const requestUrl = new URL(c.req.url);
  const headerKey = c.req.header("x-postback-key") || c.req.header("authorization");
  const queryKey = headerKey ? null : requestUrl.searchParams.get("key");
  const auth = headerKey || queryKey;

  // 0) 限流护栏：#666 A4 按「密钥摘要 + 来源 IP」分桶，同 IP 下不同联盟密钥各自独立配额，
  //    无密钥请求按 `postback:anon:${sourceIp}` 分桶；摘要截断 12 位 hex，避免明文密钥进入日志/键名。
  //    统一 429 信封 + Retry-After（api-plan §4.2）。本地 dev 不连远端限流，逻辑由 mock 层单测。
  const sourceIp =
    c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const keyHash = auth ? (await sha256Hex(auth)).slice(0, 12) : "anon";
  const rl = await env.POSTBACK_RATE_LIMITER.limit({ key: `postback:${keyHash}:${sourceIp}` });
  if (!rl.success) {
    c.header("Retry-After", "60");
    return c.json({ ok: false, status: 429, error: "rate limited" }, 429);
  }

  // 1) 回传密钥鉴权（fail → 401）。#666 A2：优先按 Network 密钥（npk_ 前缀，摘要点查）；
  //    否则回落全局 POSTBACK_KEY，并受 POSTBACK_GLOBAL_KEY_MODE（allow|warn|deny）灰度约束。
  if (!auth) return c.json({ ok: false, status: 401 }, 401);
  // ?key= 会让密钥进入联盟侧/代理日志：仍兼容，但每次使用都告警计数，供下线评估。
  if (queryKey) console.warn("[postback] deprecated query key used");
  let authNetworkId: string | null = null;
  let networkKey: Awaited<ReturnType<typeof resolveNetworkByPostbackKey>>;
  try {
    networkKey = await resolveNetworkByPostbackKey(env.DB, auth);
  } catch {
    return c.json({ ok: false, status: 503, error: "postback auth unavailable" }, 503);
  }
  if (networkKey) {
    if (networkKey.status !== "active") return c.json({ ok: false, status: 401 }, 401);
    authNetworkId = networkKey.networkId;
  } else {
    // #666 A1：常量时间比较（safeEqual）——避免 `!==` 造成逐字符时序侧信道。
    if (!safeEqual(auth, env.POSTBACK_KEY)) return c.json({ ok: false, status: 401 }, 401);
    const mode = globalKeyMode(env.POSTBACK_GLOBAL_KEY_MODE);
    if (mode === "deny") return c.json({ ok: false, status: 401, error: "global postback key disabled" }, 401);
    if (mode === "warn") console.warn("[postback] global key used", { via: queryKey ? "query" : "header" });
  }

  // 2) body 校验（结构非法 → 400）
  const runtime = await loadRuntimeSettings(env);
  const aliasConfig = runtime.postbackAliases as unknown as Record<string, string[]>;
  let rawBody: unknown;
  const queryParams = new URLSearchParams(requestUrl.search);
  let params = queryParams;
  try {
    if (c.req.method === "GET") {
      rawBody = undefined;
    } else if (c.req.header("content-type")?.includes("application/json")) {
      rawBody = await c.req.json();
    } else if (c.req.header("content-type")?.includes("application/x-www-form-urlencoded")) {
      params = new URLSearchParams(await c.req.text());
      for (const [key, value] of queryParams) params.append(key, value);
      rawBody = undefined;
    } else {
      return c.json({ ok: false, status: 400 }, 400);
    }
  } catch {
    return c.json({ ok: false, status: 400 }, 400);
  }
  if (rawBody !== undefined && (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody))) {
    return c.json({ ok: false, status: 400, error: "invalid postback body" }, 400);
  }
  function hasControlChar(value: string): boolean {
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) return true;
    }
    return false;
  }

  const body = normalizedBody(rawBody, params, aliasConfig);
  const attributionFields = ["campaignId", "offerId", "flowId", "landingId", "sourceId"] as const;
  if (
    attributionFields.some(
      (key) =>
        body[key] !== undefined &&
        (typeof body[key] !== "string" || body[key]!.length > 128 || hasControlChar(body[key]!)),
    )
  ) {
    return c.json({ ok: false, status: 400, error: "invalid attribution field" }, 400);
  }
  const normalizedStatus = normalizePostbackStatus(body.status, params, runtime.conversionTypes);
  if (!normalizedStatus.ok) {
    return c.json({ ok: false, status: 400, error: normalizedStatus.error }, 400);
  }
  const optionalTidEnabled = /^(true|1|on)$/i.test((env.POSTBACK_OPTIONAL_TID ?? "").trim());
  const allowMissingTid = optionalTidEnabled || body.hasExplicitEmptyTid === true;
  if (typeof body.clickId !== "string" || body.clickId.length === 0 || body.clickId.length > 2048) {
    return c.json({ ok: false, status: 400 }, 400);
  }
  if (typeof body.conversionId === "string" && body.conversionId.trim().length > 0) {
    if (body.conversionId.length > 128) return c.json({ ok: false, status: 400 }, 400);
    body.conversionId = body.conversionId.trim();
  } else if (allowMissingTid && body.conversionId === undefined) {
    // 缺省 tid 或显式 tid= 时暂占位，待 clickId/status 解析完成后按 subid+status 派生稳定键。
    body.conversionId = "";
  } else {
    return c.json({ ok: false, status: 400 }, 400);
  }
  const createdAt = normalizeConversionDate(body.createdAt);
  if (createdAt === null) return c.json({ ok: false, status: 400, error: "date must be ISO-8601 or YYYYMMDD" }, 400);
  // F5：金额/币种/唯一标记严格校验；非法值明确 400，不静默落 0。
  // #346（Keitaro 口径，docs.keitaro.io postback.html Optional Parameters）：revenue/payout
  // 「Positive and negative values are supported」——负值 = rejected 扣回对冲，入账后报表 SUM
  // 自然扣减（此前非负校验无法表达拒绝对冲，Revenue 对账偏高）。类型/精度校验保留：
  // 非有限数与绝对值超 MAX_ABS_MONEY（溢出/精度风险）仍 400。
  const revenue = parseMoney(body.revenue);
  const payout = parseMoney(body.payout);
  const cost = parseMoney(body.cost);
  if (revenue === null || payout === null || cost === null) {
    return c.json({ ok: false, status: 400, error: "revenue/payout/cost must be finite numbers within ±1e12" }, 400);
  }
  const currency = normalizeCurrency(body.currency);
  if (currency === null) {
    return c.json({ ok: false, status: 400, error: "currency must be ISO-4217 (3 letters)" }, 400);
  }
  if (body.isUnique !== undefined && typeof body.isUnique !== "boolean") {
    return c.json({ ok: false, status: 400, error: "isUnique must be boolean" }, 400);
  }

  // 3) clickId 有效性归因键阶梯（#UnifiedClickId，回传全格式在线）：
  //    ① 统一 ID（点分两段，2026-12-01 起新点击）→ 键 = 原串；
  //    ② 26 位 Crockford 短引用（#567-#574 历史）→ 解码 click UUID → 键；
  //    ③ UUID（32 hex / 36 带横线）→ 规范化 UUID → 键；
  //    ④ 其余回落旧 ct3 验签（最老令牌过渡期兼容）。
  // 归因记录键 = ①/②/③ 解析出的键；④仍验签取其 payload.clickId。
  // #444：归因窗口可配置（Settings → Main，分钟）。超窗与签名非法同样拒绝，
  // 但错误文案区分「窗口外」与「令牌无效」，便于联盟侧排查；两者都不回显签名细节。
  const windowMs = runtime.main.attributionWindowMinutes * 60_000;
  const clickKey = resolveClickIdLookupKey(body.clickId) ?? decodeOutboundSubIdToUuid(body.clickId);
  let clickPayload: Ct3TokenPayload | null;
  if (clickKey) {
    let lookup = await getClickAttribution(env, clickKey);
    // 存储不可用（DO 异常/超时）≠ 令牌非法：503 可重试，避免把写入失败误报成永久 422。
    if (lookup.status === "unavailable") {
      return c.json({ ok: false, status: 503, error: "attribution storage unavailable" }, 503);
    }
    // #572：合法引用的归因写入仍在落盘（waitUntil 异步）→ 有界预算内重读；
    // 预算耗尽仍 pending 才显式分类为「待归因未落盘/写入失败」，不再与从未发出混为一谈。
    if (lookup.status === "pending") lookup = await readAttributionWithRecovery(env, clickKey);
    if (lookup.status === "unavailable") {
      return c.json({ ok: false, status: 503, error: "attribution storage unavailable" }, 503);
    }
    if (lookup.status === "expired") {
      // #545 越界转换的处理决策：DO 归因记录 7 天硬 TTL 已过。已转化过的点击由 D1 派生归因
      // （conversion_attribution，与转化同批物化）兜底——配置窗口内继续按 clickId 归因；
      // 无 D1 映射 → 显式「上下文缺失」（attribution_context_expired），绝不静默丢归因。
      const fallback = await readClickAttributionFallback(env.DB, clickKey);
      if (fallback.status === "unavailable") {
        return c.json({ ok: false, status: 503, error: "attribution storage unavailable" }, 503);
      }
      if (fallback.status === "missing") {
        return c.json({ ok: false, status: 422, error: "attribution_context_expired" }, 422);
      }
      const clickAt = Date.parse(fallback.record.clickAt);
      if (!Number.isFinite(clickAt) || Date.now() - clickAt > windowMs) {
        return c.json({ ok: false, status: 422, error: "attribution_window_exceeded" }, 422);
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
      // invalid/pending（重读后仍 pending）/记录不存在 一律 422（无法区分「从未写入」与「伪造」）；
      // pending 用独立文案显式分类，便于联盟侧排查与运维观测。
      if (lookup.status !== "captured") {
        const error =
          lookup.status === "pending"
            ? "attribution_pending_after_recovery"
            : "invalid_click_token_or_outside_attribution_window";
        return c.json({ ok: false, status: 422, error }, 422);
      }
      const record = lookup.record;
      if (Date.now() - Date.parse(record.capturedAt) > windowMs) {
        return c.json({ ok: false, status: 422, error: "attribution_window_exceeded" }, 422);
      }
      // 用记录构造与 ct3 负载同形的对象：后续归因冲突校验与转化写入路径保持不变。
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
    clickPayload = await ct3.verify(body.clickId, env.CLICK_TOKEN_SECRET, env.CLICK_TOKEN_SECRET_PREVIOUS, windowMs);
    if (!clickPayload) {
      return c.json({ ok: false, status: 422, error: "invalid_click_token_or_outside_attribution_window" }, 422);
    }
  }
  if (
    attributionFields.some(
      (field) =>
        body[field] !== undefined &&
        (clickPayload.attributionLocked === true || Boolean(clickPayload[field])) &&
        body[field] !== (clickPayload[field] ?? ""),
    )
  ) {
    return c.json({ ok: false, status: 400, error: "signed attribution cannot be overridden" }, 400);
  }

  // #666 A2：Network 密钥只能回传归属本 Network 的点击（点击 → offer → network_id），防跨联盟伪造。
  if (authNetworkId !== null) {
    const ownerOfferId = body.offerId ?? clickPayload.offerId;
    let owner: { network_id: string | number | null } | null;
    try {
      owner = ownerOfferId
        ? await queryOne<{ network_id: string | number | null }>(env.DB, "SELECT network_id FROM offers WHERE id = ?", [
            ownerOfferId,
          ])
        : null;
    } catch {
      return c.json({ ok: false, status: 503, error: "postback auth unavailable" }, 503);
    }
    if (!owner || owner.network_id == null || String(owner.network_id) !== authNetworkId) {
      return c.json({ ok: false, status: 403, error: "postback key not authorized for this click" }, 403);
    }
  }

  // #1188 P0-1（Keitaro Postback「Postback Processing / When a Postback is Ignored」）：
  // status 缺失、或未被训练/未命中任何配置类型时，Keitaro 语义是**忽略请求并记日志**；
  // 旧行为把它归一成 approved + sale 计入收入（假转化、污染 ROI 与 CAPI），属数据风险。
  // POSTBACK_STATUS_MODE：ignore（默认）/ warn（同样不入账，额外结构化告警）/ allow（旧行为，一键回滚）。
  // 判定放在鉴权 / 字段校验 / 归因解析 / Network 归属校验之后、写库之前：
  // 既保住既有 4xx 语义（非法点击、跨 Network 伪造不被忽略分支吞掉），又绝不产生假转化。
  const statusMode = postbackStatusMode(env.POSTBACK_STATUS_MODE);
  if (!normalizedStatus.recognized && statusMode !== "allow") {
    const reason = normalizedStatus.status === undefined ? "missing_status" : "unsupported_status";
    // 软指标表（admin_logs）：写失败不阻断，忽略语义不受日志可用性影响。
    await batchInsertAdminLogs(env.DB, [
      {
        category: "postback",
        action: "ignored",
        error: reason,
        metadata: JSON.stringify({
          reason,
          status_raw: normalizedStatus.statusRaw ?? null,
          mode: statusMode,
          conversion_id: body.conversionId,
          click_id: body.clickId.slice(0, 256),
        }),
      },
    ]);
    if (statusMode === "warn") {
      console.warn("[postback] ignored untrained status", {
        reason,
        statusRaw: normalizedStatus.statusRaw ?? null,
        conversionId: body.conversionId,
      });
    }
    return c.json({ ok: true, status: 202, ignored: reason }, 202);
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
    campaignId: body.campaignId ?? clickPayload.campaignId,
    offerId: body.offerId ?? clickPayload.offerId,
    flowId: body.flowId ?? clickPayload.flowId,
    landingId: body.landingId ?? clickPayload.landingId,
    sourceId: body.sourceId ?? clickPayload.sourceId,
    revenue,
    payout,
    cost,
    currency,
    networkScope,
    isUnique: body.isUnique === true,
    status: normalizedStatus.status,
    statusRaw: normalizedStatus.statusRaw,
    createdAt,
    clickDatetime: clickPayload.issuedAt,
  };
  let campaign: CampaignEntity | null;
  let source: SourceEntity | null;
  // #290：归因 Offer 的结算策略行（payout/payout_type/payout_auto/currency）。
  // 入账路径非点击热路径（每转化一次 D1 读，与 campaign/source 查询同批并行）；offer 缺失/归档
  // → null → 请求参数原样入账（现行为）。
  let offerPolicy: OfferPayoutPolicy | null = null;
  try {
    const [campaignResult, sourceResult, offerResult] = await Promise.all([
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
  } catch {
    return c.json({ ok: false, status: 503, error: "outbound configuration lookup unavailable" }, 503);
  }
  // #290：结算策略消费——payout/currency 默认值按 Offer 配置裁决（Keitaro creating-offer 口径，
  // 见 resolveConversionPayout）；落库与出站 S2S（buildPostbackRequests 的 {payout}/{currency} 宏）
  // 共用同一裁决值，保证内外一致。
  const settled = resolveConversionPayout(offerPolicy, { payout, currency });
  rec.payout = settled.payout;
  rec.currency = settled.currency ?? currency;

  // #1188 F3：双写原币与账户币种换算值（当汇率存在时写入 revenue_account / payout_account；
  // 缺失汇率保持 null，不静默混算，保持负值扣回兼容）。
  const accountCurrency = (runtime.main.currency || "USD").toUpperCase();
  rec.accountCurrency = accountCurrency;
  const sourceCurrency = (rec.currency || "USD").toUpperCase();
  if (sourceCurrency === accountCurrency) {
    rec.revenueAccount = rec.revenue ?? 0;
    rec.payoutAccount = rec.payout ?? 0;
  } else {
    const { rates } = await loadFxRates(env);
    const revConv = convertAmount(rec.revenue ?? 0, sourceCurrency, accountCurrency, rates);
    const payConv = convertAmount(rec.payout ?? 0, sourceCurrency, accountCurrency, rates);
    rec.revenueAccount = revConv.ok ? revConv.amount : null;
    rec.payoutAccount = payConv.ok ? payConv.amount : null;
  }
  const requests = buildPostbackRequests(rec, campaign, source, null, runtime.conversionTypes);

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
      return c.json(
        {
          ok: false,
          status: 400,
          error: `illegal conversion status transition: ${currentStatus} -> ${rec.status}`,
        },
        400,
      );
    }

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
    if (e instanceof AttributionConflictError)
      return c.json({ ok: false, status: 409, error: "conversion attribution conflict" }, 409);
    // D1 写失败 → 502（5xx 语义，可重试）；不把写入异常伪装成 2xx
    return c.json({ ok: false, status: 502, error: "conversion write unavailable" }, 502);
  }
});
