// settings-retry.ts —— Issue #437: transient settings load failures.
// Pure helpers for the /settings/* query retry policy and user-facing errors.
// Kept free of browser APIs so vitest runs them in Node.
import { z } from "zod";
import { ApiError } from "./api";

/** Max automatic retries for a transient settings fetch (exponential backoff). */
export const MAX_RETRIES = 3;

/** Base backoff in ms; each retry doubles it up to RETRY_MAX_DELAY_MS. */
export const RETRY_BASE_DELAY_MS = 500;
export const RETRY_MAX_DELAY_MS = 8_000;

export class SettingsResponseError extends Error {
  constructor(path: string) {
    super(`设置响应格式无效（${path}）。请点击重试。`);
    this.name = "SettingsResponseError";
  }
}

const settingsResponseSchema = z.object({
  ok: z.literal(true),
  keys: z.array(z.string()),
  postback: z.object({ path: z.string(), key: z.string(), method: z.string() }),
  // #499 D08：只读 effective 元数据（可选，兼容旧后端）。
  settingsEffective: z.object({ system: z.object({ archiveRetentionDays: z.number().nullable() }) }).optional(),
  settings: z.object({
    main: z.object({
      landingPath: z.string(),
      currency: z.string(),
      reportTimezone: z.string(),
      aliases: z.record(z.string(), z.string()),
      s2sTimeoutSeconds: z.number(),
      attributionWindowMinutes: z.number().optional(),
      autosave: z.boolean(),
      adminByIp: z.boolean(),
      trackingCookies: z.boolean(),
      phpLandings: z.boolean(),
      ignorePrefetch: z.boolean(),
    }),
    bots: z.object({
      enableUserAgentList: z.boolean(),
      enableIpList: z.boolean(),
      emptyUaAsBot: z.boolean(),
      skipBotCost: z.boolean(),
      extraIpList: z.string(),
      extraSignatures: z.string(),
      enableDatacenterAsnList: z.boolean(),
      customAsnList: z.string(),
      enableTrustedBotList: z.boolean(),
      trustedAsnList: z.string(),
      trustedIpList: z.string(),
    }),
    system: z.object({
      auditLogRetentionDays: z.number(),
      lpTokenMinutes: z.number(),
      archiveRetentionDays: z.number(),
      reportDisplay: z.enum(["tree", "table"]),
      reportConversionDate: z.enum(["click", "conversion"]),
      statsEnabled: z.boolean(),
      statsRetentionDays: z.number(),
      postbackQueueDelaySeconds: z.number().default(10),
      s2sRetryBaseSeconds: z.number().default(15),
      reportCacheTtlSeconds: z.number().default(120),
      statsCacheTtlSeconds: z.number().default(60),
      backfillIntervalMinutes: z.number().default(5),
    }),
    privacy: z.object({ allowCollectingData: z.boolean() }),
    custom_metrics: z.object({
      items: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          formula: z.string(),
          format: z.enum(["number", "money", "percent"]),
          decimals: z.number(),
          highlighting: z.array(
            z.object({
              op: z.enum(["<", "<=", ">", ">="]),
              threshold: z.number(),
              tone: z.enum(["neg", "pos"]),
            }),
          ),
        }),
      ),
    }),
    conversion_types: z.object({
      items: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          values: z.array(z.string()),
          nextStatuses: z.array(z.string()),
          includeInConversions: z.boolean(),
          includeInRevenue: z.boolean(),
          sendPostback: z.boolean(),
          offerCapacity: z.enum(["increase", "decrease", "ignore"]).optional(),
          trackingSnippet: z.string().optional(),
        }),
      ),
    }),
    postback: z.object({
      aliases: z.object({
        subid: z.array(z.string()),
        status: z.array(z.string()),
        payout: z.array(z.string()),
        tid: z.array(z.string()),
        date: z.array(z.string()),
      }),
    }),
    geo_profiles: z.object({
      items: z.array(z.object({ id: z.string(), name: z.string(), countries: z.array(z.string()) })),
    }),
    templates: z.object({
      sources: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          transMode: z.string().nullable(),
          tokenString: z.string().nullable(),
          slots: z.array(
            z.object({
              key: z.string(),
              parameter: z.string(),
              placeholder: z.string(),
              label: z.string(),
              role: z.string().nullable(),
              enabled: z.boolean(),
            }),
          ),
          basedOn: z.array(z.string()),
        }),
      ),
      networks: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          preferMethod: z.string().nullable(),
          autoClickId: z.object({ enable: z.boolean(), suffix: z.string(), clidParam: z.string() }),
          postbackHolder: z.object({
            clid: z.string().nullable(),
            payout: z.string().nullable(),
            currency: z.string().nullable(),
            txid: z.string().nullable(),
            event: z.string().nullable(),
            status: z.string().nullable(),
            uri: z.string().nullable(),
          }),
          basedOn: z.array(z.string()),
        }),
      ),
    }),
  }),
});

/** Validate the fields Settings renders. Preserve additional server fields for shared consumers. */
export function parseSettingsResponse<T = unknown>(value: unknown): T {
  const parsed = settingsResponseSchema.safeParse(value);
  if (!parsed.success) throw new SettingsResponseError(parsed.error.issues[0]?.path.join(".") || "response");
  return value as T;
}

/**
 * True when the fetch may succeed on retry: network flake, request timeout (status 0),
 * or server-side failure (5xx). A 4xx is a stable contract error (auth/validation);
 * retrying it adds load without a chance of success.
 */
export function isRetryableError(error: unknown): boolean {
  if (error instanceof SettingsResponseError) return false;
  if (error instanceof ApiError) {
    // status 0 = request timed out (see api.ts). 5xx = server transient.
    return error.status === 0 || error.status >= 500;
  }
  // Raw network failure (TypeError "Failed to fetch", AbortError, timeouts) -> retry.
  return true;
}

/** Retry transient failures up to the configured automatic retry count. */
export function shouldRetrySettings(failureCount: number, error: unknown): boolean {
  return isRetryableError(error) && failureCount < MAX_RETRIES;
}

/** Exponential backoff delay for the given retry attempt (0-based), capped. */
export function retryDelayMs(attempt: number): number {
  const delay = RETRY_BASE_DELAY_MS * 2 ** attempt;
  return Math.min(delay, RETRY_MAX_DELAY_MS);
}

/** Shared React Query options for every consumer of the settings cache. */
export const settingsRetryOptions = { retry: shouldRetrySettings, retryDelay: retryDelayMs };

/** User-facing message for a failed settings load (no raw "Failed to fetch"). */
export function formatSettingsError(error: unknown): string {
  if (error instanceof SettingsResponseError) return error.message;
  if (error instanceof ApiError) {
    if (error.status === 0) return "请求超时，请检查网络连接后重试。";
    if (error.status === 401) return "登录状态已失效，请刷新页面重新登录。";
    if (error.status >= 500) return `服务器暂时不可用（HTTP ${error.status}），请稍后重试。`;
    return `设置加载失败：${error.message}`;
  }
  return "无法连接服务器，设置加载失败。请检查网络后点击重试。";
}
