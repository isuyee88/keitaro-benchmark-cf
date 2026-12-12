// capi.ts —— 广告平台转化回传（Meta CAPI / TikTok Events API，后端差距 K1，issue #542）。
//
// 安全边界（本文件不含任何密钥）：
//   - 配置存 D1 `app_settings` key "capi"（仅 source id / 事件名 / 开关 / 游标，zod strict 白名单）；
//   - 平台访问令牌只从 env secret 读取：`FB_CAPI_ACCESS_TOKEN` / `TIKTOK_EVENTS_ACCESS_TOKEN`
//     （本地 .dev.vars / 生产 wrangler secret），绝不落 D1、绝不回显到 API 或日志；
//   - 出站目标为固定平台端点（不接收可配置 URL，无 SSRF 面）；令牌在请求头/体，不进 URL；
//   - 幂等：`event_id = conversion_id`（平台侧按 event_id 去重），本地游标记录已成功投递的
//     最大 created_at（失败事件游标不前移，下次 dispatch 重试；同转换不会计费两次）。
//
// 触发方式：当前由管理端 API（routes/capi.ts）+ Integrations 页面「同步」触发；自动接线
// （cron/postback 钩子）不在本包写集内，见 PR 报告缺口。
import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";

import type { Env } from "../types";
import { executeSql, queryAll, queryOne } from "../infra/db";
import { batchInsertAdminLogs } from "./admin-logs";
import { mainSettingsSchema } from "./settings";

export const CAPI_SETTINGS_KEY = "capi";
export const CAPI_PLATFORMS = ["facebook", "tiktok", "google"] as const;
export type CapiPlatform = (typeof CAPI_PLATFORMS)[number];

export const FB_DEFAULT_API_VERSION = "v23.0";
export const FB_EVENTS_URL = (apiVersion: string, sourceId: string) =>
  `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(sourceId)}/events`;
export const TIKTOK_EVENTS_URL = "https://business-api.tiktok.com/open_api/v1.3/event/track/";
/** #937 Google Analytics 4 / Enhanced Conversions Measurement Protocol endpoint (sourceId = G-XXXX measurement_id). */
export const GOOGLE_EVENTS_URL = (measurementId: string) =>
  `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(measurementId)}`;
export const CAPI_DEFAULT_DISPATCH_LIMIT = 25;
export const CAPI_DEFAULT_WINDOW_HOURS = 24;
export const CAPI_TIMEOUT_MS = 10_000;
export const CAPI_MAX_ATTEMPTS = 2;

// 空串合法（未启用平台）；「启用时必须填 source id」由路由/调度层强制。
const sourceIdSchema = z
  .string()
  .trim()
  .max(64)
  .regex(/^[A-Za-z0-9_-]*$/);
const eventNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const testEventCodeSchema = z
  .string()
  .trim()
  .max(128)
  .regex(/^[A-Za-z0-9_-]*$/);

export const capiPlatformSchema = z.object({
  enabled: z.boolean().default(false),
  /** Facebook Pixel ID / TikTok Pixel Code（事件源 ID）。 */
  sourceId: sourceIdSchema.default(""),
  /** 平台事件名（Meta 建议 [A-Za-z][A-Za-z0-9_]{0,63}；默认 Purchase）。 */
  eventName: eventNameSchema.default("Purchase"),
  /** Facebook Test Event Code（可选，非密钥）。 */
  testEventCode: testEventCodeSchema.default(""),
  /** 已成功投递的最大 created_at（ISO8601）；空=首次从窗口起点开始。 */
  cursor: z.string().max(40).optional(),
  /** 复合游标 tiebreak：与 cursor 同时间戳的最后已投递 conversion_id。 */
  cursorId: z.string().max(256).optional(),
});

export const capiConfigSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    facebook: capiPlatformSchema,
    tiktok: capiPlatformSchema,
    google: capiPlatformSchema.default({ enabled: false, sourceId: "", eventName: "purchase", testEventCode: "" }),
  })
  .strict();

export type CapiPlatformConfig = z.infer<typeof capiPlatformSchema>;
export type CapiConfig = z.infer<typeof capiConfigSchema>;

/** 缺省配置显式给出全字段（zod 的 .default({}) 不会回填嵌套字段默认值）。 */
export const DEFAULT_PLATFORM_CONFIG: CapiPlatformConfig = {
  enabled: false,
  sourceId: "",
  eventName: "Purchase",
  testEventCode: "",
};
export const DEFAULT_CAPI_CONFIG: CapiConfig = {
  schemaVersion: 1,
  facebook: { ...DEFAULT_PLATFORM_CONFIG },
  tiktok: { ...DEFAULT_PLATFORM_CONFIG },
  google: { ...DEFAULT_PLATFORM_CONFIG, eventName: "purchase" },
};

/** 合并：只接受白名单字段；未知键（如 token/secret）一律拒绝。 */
export function parsePlatformInput(input: unknown): CapiPlatformConfig {
  return capiPlatformSchema.strict().parse(input);
}

export async function readCapiConfig(db: D1Database): Promise<CapiConfig> {
  const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = ?", [
    CAPI_SETTINGS_KEY,
  ]);
  if (!row) return { ...DEFAULT_CAPI_CONFIG };
  try {
    const parsed = capiConfigSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : { ...DEFAULT_CAPI_CONFIG };
  } catch {
    return { ...DEFAULT_CAPI_CONFIG };
  }
}

export async function saveCapiConfig(db: D1Database, config: CapiConfig): Promise<void> {
  await executeSql(
    db,
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [CAPI_SETTINGS_KEY, JSON.stringify(config)],
  );
}

/** 全局默认货币（app_settings `main`，脱敏仅取 currency；缺失回退 USD）。非热路径，供 cron 自动投递使用。 */
export async function readCapiCurrency(db: D1Database): Promise<string> {
  try {
    const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = 'main'");
    if (row) return mainSettingsSchema.parse(JSON.parse(row.value)).currency;
  } catch {
    // 缺省/非 JSON 主设置 → 回退 USD。
  }
  return "USD";
}

/** 令牌只读自 env secret（绝不落库/回显）。 */
export function capiTokenConfigured(env: Env | CapiSecretEnv, platform: CapiPlatform): boolean {
  const s = env as CapiSecretEnv;
  const value =
    platform === "facebook"
      ? s.FB_CAPI_ACCESS_TOKEN
      : platform === "tiktok"
        ? s.TIKTOK_EVENTS_ACCESS_TOKEN
        : s.GOOGLE_CAPI_API_SECRET;
  return typeof value === "string" && value.trim().length > 0;
}

/** 仅访问令牌的 env 射影（类型窄化；真实 Env 不声明这些 secret 字段）。 */
export interface CapiSecretEnv {
  FB_CAPI_ACCESS_TOKEN?: string;
  TIKTOK_EVENTS_ACCESS_TOKEN?: string;
  GOOGLE_CAPI_API_SECRET?: string;
  FB_CAPI_API_VERSION?: string;
}

export function capiSecretEnv(env: Env | CapiSecretEnv): CapiSecretEnv {
  return env as CapiSecretEnv;
}

export function platformCursor(
  config: CapiConfig,
  platform: CapiPlatform,
): { createdAt: string; conversionId: string | null } | null {
  const c = config[platform].cursor;
  if (!c || c.length === 0) return null;
  const id = config[platform].cursorId;
  return { createdAt: c, conversionId: id && id.length > 0 ? id : null };
}

// ---------------------------------------------------------------------------
// 事件映射
// ---------------------------------------------------------------------------

export interface CapiConversionEventInput {
  conversionId: string;
  clickId: string;
  campaignId?: string | null;
  offerId?: string | null;
  sourceId?: string | null;
  status?: string | null;
  revenue?: number | null;
  createdAt: string;
  /** sub_ids_json 解析出的别名映射（键受控）。 */
  subIds?: Record<string, string | number>;
  /** 点击上下文身份字段（#1188 P1-k）：来自 conversion_click_context。 */
  clientIp?: string | null;
  clientUserAgent?: string | null;
  eventSourceUrl?: string | null;
  fbclid?: string | null;
  fbc?: string | null;
  fbp?: string | null;
  ttclid?: string | null;
  externalId?: string | null;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value.trim().toLowerCase());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function formatFbc(fbclid: string, capturedAtIso?: string): string {
  if (fbclid.startsWith("fb.")) return fbclid;
  const ms = capturedAtIso ? Date.parse(capturedAtIso) : Date.now();
  const ts = Number.isFinite(ms) ? ms : Date.now();
  return `fb.1.${ts}.${fbclid}`;
}

/** 点击参数（sub ids 别名）并入事件体前做键/值清洗。 */
export function sanitizeSubIds(subIds: unknown, limit = 16): Record<string, string | number> {
  if (!subIds || typeof subIds !== "object") return {};
  const out: Record<string, string | number> = {};
  const entries = Object.entries(subIds as Record<string, unknown>);
  for (const [key, value] of entries) {
    if (Object.keys(out).length >= limit) break;
    if (!/^[A-Za-z0-9_]{1,32}$/.test(key)) continue;
    if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "string" && value.length > 0 && value.length <= 200) out[key] = value;
  }
  return out;
}

export function unixSeconds(iso: string, nowMs = Date.now()): number {
  const ms = !Number.isNaN(Date.parse(iso)) ? Date.parse(iso) : nowMs;
  return Math.floor(ms / 1000);
}

export interface CapiEventPayload {
  raw: unknown;
  eventIds: string[];
}

function baseEvent(event: CapiConversionEventInput, eventName: string) {
  return {
    event_id: event.conversionId,
    event_time: unixSeconds(event.createdAt),
    event: eventName,
    click_id: event.clickId,
    campaign_id: event.campaignId ?? undefined,
    offer_id: event.offerId ?? undefined,
    source_id: event.sourceId ?? undefined,
    status: event.status ?? undefined,
    value: typeof event.revenue === "number" && Number.isFinite(event.revenue) ? event.revenue : 0,
  };
}

/** Meta CAPI payload（graph.facebook.com/<version>/<pixel>/events）。 */
export async function facebookEventPayload(
  events: CapiConversionEventInput[],
  eventName: string,
  currency: string,
  testEventCode?: string,
): Promise<CapiEventPayload> {
  const data = await Promise.all(
    events.map(async (event) => {
      const base = baseEvent(event, eventName);
      const customData: Record<string, unknown> = {
        value: base.value,
        currency,
        content_ids: event.offerId != null && event.offerId !== "" ? [event.offerId] : undefined,
        click_id: event.clickId,
      };
      const cleaned = sanitizeSubIds(event.subIds);
      if (Object.keys(cleaned).length > 0) customData.sub_ids = cleaned;

      const userData: Record<string, unknown> = {};
      if (event.clientIp) userData.client_ip_address = event.clientIp;
      if (event.clientUserAgent) userData.client_user_agent = event.clientUserAgent;
      const fbc = event.fbc || (event.fbclid ? formatFbc(event.fbclid, event.createdAt) : undefined);
      if (fbc) userData.fbc = fbc;
      if (event.fbp) userData.fbp = event.fbp;
      if (event.externalId) userData.external_id = await sha256Hex(event.externalId);

      return {
        event_name: base.event,
        event_time: base.event_time,
        event_id: base.event_id,
        action_source: "website",
        ...(event.eventSourceUrl ? { event_source_url: event.eventSourceUrl } : {}),
        ...(Object.keys(userData).length > 0 ? { user_data: userData } : {}),
        custom_data: customData,
      };
    }),
  );
  return {
    raw: { data, ...(testEventCode && testEventCode.length > 0 ? { test_event_code: testEventCode } : {}) },
    eventIds: events.map((e) => e.conversionId),
  };
}

/** TikTok Events API payload（business-api.tiktok.com/open_api/v1.3/event/track/）。 */
export async function tiktokEventPayload(
  events: CapiConversionEventInput[],
  eventName: string,
  currency: string,
): Promise<CapiEventPayload> {
  const data = await Promise.all(
    events.map(async (event) => {
      const base = baseEvent(event, eventName);
      const properties: Record<string, unknown> = {
        value: base.value,
        currency,
        content_id: event.offerId ?? undefined,
        content_type: "product",
        order_id: event.conversionId,
        click_id: event.clickId,
      };
      const cleaned = sanitizeSubIds(event.subIds);
      if (Object.keys(cleaned).length > 0) properties.sub_ids = cleaned;

      const user: Record<string, unknown> = {};
      if (event.clientIp) user.ip = event.clientIp;
      if (event.clientUserAgent) user.user_agent = event.clientUserAgent;
      if (event.ttclid) user.ttclid = event.ttclid;
      if (event.externalId) user.external_id = await sha256Hex(event.externalId);

      return {
        event: base.event,
        event_time: base.event_time,
        event_id: base.event_id,
        ...(Object.keys(user).length > 0 ? { user } : {}),
        ...(event.eventSourceUrl ? { page: { url: event.eventSourceUrl } } : {}),
        properties,
      };
    }),
  );
  return { raw: { event_source: "web", data }, eventIds: events.map((e) => e.conversionId) };
}

/** #937 Google Enhanced Conversions / GA4 MP payload（带 transaction_id=event_id=conversionId 去重）。 */
export function googleEventPayload(
  events: CapiConversionEventInput[],
  eventName: string,
  currency: string,
): CapiEventPayload {
  const firstClickId = events[0]?.clickId || "server";
  const mapped = events.map((event) => {
    const base = baseEvent(event, eventName);
    const cleaned = sanitizeSubIds(event.subIds);
    return {
      name: base.event,
      params: {
        transaction_id: base.event_id,
        event_id: base.event_id,
        value: base.value,
        currency,
        click_id: event.clickId,
        ...(event.campaignId ? { campaign_id: event.campaignId } : {}),
        ...(event.offerId ? { offer_id: event.offerId } : {}),
        ...(Object.keys(cleaned).length > 0 ? { sub_ids: cleaned } : {}),
      },
    };
  });
  return {
    raw: {
      client_id: firstClickId,
      timestamp_micros: String(unixSeconds(events[0]?.createdAt ?? new Date().toISOString()) * 1_000_000),
      events: mapped,
    },
    eventIds: events.map((e) => e.conversionId),
  };
}

export async function buildPlatformPayload(
  platform: CapiPlatform,
  events: CapiConversionEventInput[],
  eventName: string,
  currency: string,
  testEventCode?: string,
): Promise<CapiEventPayload> {
  if (platform === "facebook") return facebookEventPayload(events, eventName, currency, testEventCode);
  if (platform === "google") return googleEventPayload(events, eventName, currency);
  return tiktokEventPayload(events, eventName, currency);
}

/** 出站请求的日志化 URL（不含令牌；端点固定）。 */
export function providerEndpoint(platform: CapiPlatform, config: CapiConfig, env: CapiSecretEnv): string {
  if (platform === "facebook") {
    const apiVersion = env.FB_CAPI_API_VERSION?.trim() || FB_DEFAULT_API_VERSION;
    return FB_EVENTS_URL(apiVersion, config.facebook.sourceId);
  }
  if (platform === "google") return GOOGLE_EVENTS_URL(config.google.sourceId);
  return TIKTOK_EVENTS_URL;
}

// ---------------------------------------------------------------------------
// 出站发送与调度
// ---------------------------------------------------------------------------

export interface CapiAttempt {
  platform: CapiPlatform;
  status: number | null;
  error?: string;
  latencyMs: number;
  attempts: number;
  eventIds: string[];
  ok: boolean;
}

export interface DispatchOptions {
  /** 覆盖窗口起点（ISO）；默认取平台游标或最近 24h。 */
  since?: string;
  limit?: number;
  /** 测试注入：仅发送指定 conversion ids（≤200）。 */
  conversionIds?: string[];
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export interface DispatchSummary {
  platform: CapiPlatform;
  since: string | null;
  conversions: number;
  attempted: boolean;
  sent: number;
  delivered: boolean;
  status: number | null;
  error?: string;
  latencyMs: number;
}

export interface CapiStore {
  loadConversions(
    sinceIso: string,
    limit: number,
    sinceConversionId?: string | null,
  ): Promise<CapiConversionEventInput[]>;
  log(entry: {
    status: number | null;
    error?: string;
    latencyMs: number;
    attempts: number;
    eventIds: string[];
  }): Promise<void>;
  advanceCursor(platform: CapiPlatform, createdAt: string, conversionId?: string): Promise<void>;
}

/** 生产 store：D1 读 conversions + admin_logs 落痕 + app_settings 游标推进（按平台）。 */
export function createD1CapiStore(db: D1Database, conversionIds?: string[]): CapiStore {
  return {
    loadConversions: (sinceIso, limit, sinceConversionId) =>
      loadConversionsForDispatch(db, sinceIso, limit, conversionIds, sinceConversionId),
    log: async (entry) => {
      await batchInsertAdminLogs(db, [
        {
          category: "capi",
          action: "outbound_event",
          method: "POST",
          status: entry.status ?? undefined,
          error: entry.error,
          latencyMs: entry.latencyMs,
          metadata: JSON.stringify({
            platform: "capi",
            attempts: entry.attempts,
            eventIds: entry.eventIds.slice(0, 25),
          }),
        },
      ]);
    },
    advanceCursor: async (platform, createdAt, conversionId) => {
      const config = await readCapiConfig(db);
      const curAt = config[platform].cursor;
      const curId = config[platform].cursorId ?? "";
      const nextId = conversionId ?? "";
      if (curAt && (curAt > createdAt || (curAt === createdAt && curId >= nextId))) return;
      config[platform].cursor = createdAt;
      if (conversionId !== undefined) config[platform].cursorId = conversionId;
      await saveCapiConfig(db, config);
    },
  };
}

/**
 * 「视为真实转化、应投递给 CAPI」的 conversion-type 值。真实写路径（normalizePostbackStatus）
 * 会把 approved 回传落库为该转化类型 id（如 'sale'），而旧数据/部分路径仍是计量桶 'approved'。
 * 与容量计数（migrations/0043）同口径：status 或 conversion_type 命中任一即视为已转化。
 */
const CONVERTED_STATUSES = ["approved", "sale", "lead", "registration", "deposit"] as const;
const CONVERTED_STATUS_IN = `IN (${CONVERTED_STATUSES.map(() => "?").join(",")})`;

function safeJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** 读取「光标之后待投递的已转化（approved/sale/...）」；支持复合游标 `(created_at, conversion_id)`。 */
export async function loadConversionsForDispatch(
  db: D1Database,
  sinceIso: string,
  limit: number,
  conversionIds?: string[],
  sinceConversionId?: string | null,
): Promise<CapiConversionEventInput[]> {
  const scope = conversionIds !== undefined && conversionIds.length > 0 ? conversionIds.slice(0, 200) : null;
  const cursorClause = sinceConversionId
    ? "(c.created_at > ? OR (c.created_at = ? AND c.conversion_id > ?))"
    : "c.created_at > ?";
  const cursorParams = sinceConversionId ? [sinceIso, sinceIso, sinceConversionId] : [sinceIso];
  const sql = `
    SELECT c.conversion_id, c.click_id, c.campaign_id, c.offer_id, c.source_id, c.status,
           COALESCE(c.revenue_account, c.revenue) AS revenue, c.created_at, ctx.captured_at, ctx.network_json, ctx.client_json, ctx.dimensions_json, ctx.sub_ids_json
      FROM conversions c
      LEFT JOIN conversion_click_context ctx
             ON ctx.campaign_id = c.campaign_id AND ctx.click_id = c.click_id
     WHERE (c.status ${CONVERTED_STATUS_IN} OR c.conversion_type ${CONVERTED_STATUS_IN})
       AND ${cursorClause}
       ${scope ? "AND c.conversion_id IN (SELECT value FROM json_each(?))" : ""}
     ORDER BY c.created_at ASC, c.conversion_id ASC
     LIMIT ?`;
  const params: unknown[] = scope
    ? [...CONVERTED_STATUSES, ...CONVERTED_STATUSES, ...cursorParams, JSON.stringify(scope), limit]
    : [...CONVERTED_STATUSES, ...CONVERTED_STATUSES, ...cursorParams, limit];
  const rows = await queryAll<{
    conversion_id: string;
    click_id: string;
    campaign_id: string | null;
    offer_id: string | null;
    source_id: string | null;
    status: string | null;
    revenue: number | null;
    created_at: string;
    captured_at: string | null;
    network_json: string | null;
    client_json: string | null;
    dimensions_json: string | null;
    sub_ids_json: string | null;
  }>(db, sql, params);
  return rows.map((row) => {
    const net = safeJsonObject(row.network_json);
    const client = safeJsonObject(row.client_json);
    const dims = safeJsonObject(row.dimensions_json);
    const fbclid = strOrNull(client.fbclid);
    const fbc = strOrNull(client.fbc) ?? (fbclid ? formatFbc(fbclid, row.captured_at ?? row.created_at) : null);
    const eventSourceUrl =
      strOrNull(client.eventSourceUrl) ?? strOrNull(client.event_source_url) ?? strOrNull(dims.referrer);
    let parsedSubIds: Record<string, string | number> = {};
    if (row.sub_ids_json) {
      try {
        parsedSubIds = sanitizeSubIds(JSON.parse(row.sub_ids_json));
      } catch {
        parsedSubIds = {};
      }
    }
    return {
      conversionId: row.conversion_id,
      clickId: row.click_id,
      campaignId: row.campaign_id,
      offerId: row.offer_id,
      sourceId: row.source_id,
      status: row.status,
      revenue: row.revenue ?? 0,
      createdAt: row.created_at,
      subIds: parsedSubIds,
      clientIp: strOrNull(net.ip),
      clientUserAgent: strOrNull(client.userAgent) ?? strOrNull(client.user_agent),
      eventSourceUrl,
      fbclid,
      fbc,
      fbp: strOrNull(client.fbp),
      ttclid: strOrNull(client.ttclid),
      externalId: strOrNull(client.externalId) ?? strOrNull(client.external_id),
    };
  });
}

function capiTokenOf(env: CapiSecretEnv, platform: CapiPlatform): string {
  if (platform === "facebook") return env.FB_CAPI_ACCESS_TOKEN ?? "";
  if (platform === "google") return env.GOOGLE_CAPI_API_SECRET ?? "";
  return env.TIKTOK_EVENTS_ACCESS_TOKEN ?? "";
}

async function sendOnce(
  platform: CapiPlatform,
  url: string,
  token: string,
  payload: unknown,
  fetchImpl: typeof fetch,
): Promise<{ status: number | null; error?: string; latencyMs: number }> {
  const started = performance.now();
  const headers: Record<string, string> = { "content-type": "application/json" };
  let targetUrl = url;
  if (platform === "facebook") headers.authorization = `Bearer ${token}`;
  else if (platform === "google") targetUrl = `${url}&api_secret=${encodeURIComponent(token)}`;
  else headers["Access-Token"] = token;
  try {
    const response = await fetchImpl(targetUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(CAPI_TIMEOUT_MS),
    });
    const latencyMs = Math.round(performance.now() - started);
    if (response.ok) return { status: response.status, latencyMs };
    const text = await response.text();
    const message = parseProviderError(text);
    return { status: response.status, error: message, latencyMs };
  } catch (error) {
    const latencyMs = Math.round(performance.now() - started);
    return { status: null, error: error instanceof Error ? error.message : String(error), latencyMs };
  }
}

/** 从平台错误响应体提取简短错误（不泄露令牌；限 200 字符）。 */
export function parseProviderError(body: string): string {
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string };
      message?: string;
    };
    const message = parsed.error?.message ?? parsed.message;
    if (typeof message === "string" && message.length > 0) return message.slice(0, 200);
  } catch {
    // fall through
  }
  return body.slice(0, 200);
}

/** 发送一批事件到指定平台（固定端点，指数退避重试，2 次上限）。 */
export async function sendCapiBatch(
  platform: CapiPlatform,
  url: string,
  token: string,
  payload: unknown,
  eventIds: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<CapiAttempt> {
  let last: { status: number | null; error?: string; latencyMs: number } = { status: null, latencyMs: 0 };
  let attempts = 0;
  for (let attempt = 1; attempt <= CAPI_MAX_ATTEMPTS; attempt++) {
    attempts = attempt;
    last = await sendOnce(platform, url, token, payload, fetchImpl);
    if (last.status !== null && last.status < 500) break;
    if (attempt < CAPI_MAX_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
  }
  const ok = last.status !== null && last.status >= 200 && last.status < 300;
  return { platform, status: last.status, error: last.error, latencyMs: last.latencyMs, attempts, eventIds, ok };
}

/**
 * 调度（store 由调用方提供：生产 createD1CapiStore，测试注入 fake）：
 * 1. 配置/令牌未就绪 → 拒绝（reason=not-configured）。
 * 2. 读取游标之后（或 since）的 approved 转化（≤limit）。
 * 3. 整批单次 POST；成功 → 游标推进到批次最大 created_at；失败 → 游标不动（下次重试）。
 * 4. 结果写 admin_logs（category=capi，action=outbound_event）。
 */
export async function runCapiDispatch(
  env: CapiSecretEnv,
  platform: CapiPlatform,
  config: CapiConfig,
  currency: string,
  options: DispatchOptions,
  store: CapiStore,
): Promise<DispatchSummary> {
  const platformConfig = config[platform];
  if (!platformConfig.enabled || !platformConfig.sourceId || !capiTokenConfigured(env, platform)) {
    return {
      platform,
      since: null,
      conversions: 0,
      attempted: false,
      sent: 0,
      delivered: false,
      status: null,
      error: "not-configured",
      latencyMs: 0,
    };
  }
  const now = options.now?.() ?? Date.now();
  const savedCursor = options.since === undefined ? platformCursor(config, platform) : null;
  const since =
    options.since ?? savedCursor?.createdAt ?? new Date(now - CAPI_DEFAULT_WINDOW_HOURS * 3_600_000).toISOString();
  const sinceConversionId = options.since === undefined ? (savedCursor?.conversionId ?? null) : null;
  const limit = Math.min(Math.max(Math.floor(options.limit ?? CAPI_DEFAULT_DISPATCH_LIMIT), 1), 50);
  const events = await store.loadConversions(since, limit, sinceConversionId);
  if (events.length === 0) {
    return { platform, since, conversions: 0, attempted: false, sent: 0, delivered: false, status: null, latencyMs: 0 };
  }
  const payload = await buildPlatformPayload(
    platform,
    events,
    platformConfig.eventName,
    currency,
    platform === "facebook" ? platformConfig.testEventCode : undefined,
  );
  const token = capiTokenOf(capiSecretEnv(env), platform);
  const url = providerEndpoint(platform, config, capiSecretEnv(env));
  const attempt = await sendCapiBatch(platform, url, token, payload.raw, payload.eventIds, options.fetchImpl ?? fetch);
  await store.log({
    status: attempt.status,
    error: attempt.error,
    latencyMs: attempt.latencyMs,
    attempts: attempt.attempts,
    eventIds: attempt.eventIds,
  });
  if (attempt.ok && events.length > 0) {
    const newest = events.reduce((acc, event) => {
      if (event.createdAt > acc.createdAt) return event;
      if (event.createdAt === acc.createdAt && event.conversionId > acc.conversionId) return event;
      return acc;
    }, events[0]);
    await store.advanceCursor(platform, newest.createdAt, newest.conversionId);
  }
  return {
    platform,
    since,
    conversions: events.length,
    attempted: true,
    sent: events.length,
    delivered: attempt.ok,
    status: attempt.status,
    error: attempt.error,
    latencyMs: attempt.latencyMs,
  };
}

/** 测试事件：单条合成事件（event_id=`test-<ts>`），不推进游标。 */
export async function sendTestEvent(
  env: CapiSecretEnv & Partial<Pick<Env, "DB">>,
  platform: CapiPlatform,
  config: CapiConfig,
  currency: string,
  now: () => number = Date.now,
  fetchImpl: typeof fetch = fetch,
): Promise<CapiAttempt> {
  const platformConfig = config[platform];
  if (!platformConfig.enabled || !platformConfig.sourceId || !capiTokenConfigured(env, platform)) {
    return { platform, status: null, error: "not-configured", latencyMs: 0, attempts: 0, eventIds: [], ok: false };
  }
  const iso = new Date(now()).toISOString();
  const events: CapiConversionEventInput[] = [
    {
      conversionId: `test-${now()}`,
      clickId: `test-click-${now()}`,
      campaignId: "test",
      offerId: null,
      createdAt: iso,
      revenue: 0,
      status: "approved",
    },
  ];
  const payload = await buildPlatformPayload(platform, events, platformConfig.eventName, currency);
  const token = capiTokenOf(capiSecretEnv(env), platform);
  const url = providerEndpoint(platform, config, capiSecretEnv(env));
  return sendCapiBatch(platform, url, token, payload.raw, payload.eventIds, fetchImpl);
}

/** 最近 CAPI 出站日志（admin_logs，category=capi）。 */
export async function recentCapiLogs(
  db: D1Database,
  limit = 10,
): Promise<
  Array<{
    id: number;
    created_at: string;
    status: number | null;
    error: string | null;
    latency_ms: number | null;
    metadata: string | null;
  }>
> {
  return queryAll<{
    id: number;
    created_at: string;
    status: number | null;
    error: string | null;
    latency_ms: number | null;
    metadata: string | null;
  }>(
    db,
    `SELECT id, created_at, status, error, latency_ms, metadata
         FROM admin_logs
        WHERE category = 'capi'
        ORDER BY id DESC
        LIMIT ?`,
    [Math.min(Math.max(Math.floor(limit), 1), 50)],
  );
}

// ---------------------------------------------------------------------------
// #1188 F8-P1：Cron 自动投递接线（最小可行部分）
// ---------------------------------------------------------------------------

/** Cron 自动投递的可注入选项（生产只用 now；测试注入 fetch/store/dispatch 以避免真实出站）。 */
export interface CapiAutoDispatchOptions {
  /** 测试注入：覆盖时间源（转发给 runCapiDispatch）。 */
  now?: () => number;
  /** 每平台单次投递上限（转发给 runCapiDispatch，受其 1..50 夹取）。 */
  limit?: number;
  /** 测试注入：出站 fetch 实现。 */
  fetchImpl?: typeof fetch;
  /** 测试注入：store 工厂（默认 createD1CapiStore）。 */
  storeFactory?: (db: D1Database) => CapiStore;
  /** 测试注入：单平台调度实现（默认 runCapiDispatch）。 */
  dispatchImpl?: typeof runCapiDispatch;
}

/**
 * #1188 F8-P1 自动投递入口：读取 CAPI 配置，对每个「已启用」平台执行 runCapiDispatch。
 *
 * 复用既有 outbox/会话语义，不新增写路径：
 *   - 待投递来源 = conversions（按平台游标之后、status ∈ approved/sale/...）；
 *   - 成功后游标前移（等价「标记已投递」）；
 *   - 失败游标不动，由下一次 cron 有界重试（单次内 CAPI_MAX_ATTEMPTS=2，不无限）；
 *   - 无启用平台 → 返回 []（空转，0 外部调用、0 出站）。
 *
 * 非热路径（cron 5 分钟槽），由 cron.ts 调用；手动 /dispatch 端点语义不变。
 */
export async function runCapiAutoDispatch(env: Env, options: CapiAutoDispatchOptions = {}): Promise<DispatchSummary[]> {
  const config = await readCapiConfig(env.DB);
  const enabledPlatforms = CAPI_PLATFORMS.filter((platform) => config[platform].enabled);
  if (enabledPlatforms.length === 0) return [];
  const currency = await readCapiCurrency(env.DB);
  const store = (options.storeFactory ?? createD1CapiStore)(env.DB);
  const dispatch = options.dispatchImpl ?? runCapiDispatch;
  const summaries: DispatchSummary[] = [];
  for (const platform of enabledPlatforms) {
    summaries.push(
      await dispatch(
        capiSecretEnv(env),
        platform,
        config,
        currency,
        { now: options.now, limit: options.limit, fetchImpl: options.fetchImpl },
        store,
      ),
    );
  }
  return summaries;
}
