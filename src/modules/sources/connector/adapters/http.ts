/**
 * adapters/http.ts —— 主流广告平台成本适配器共享的 HTTP 边界辅助：
 * - 单次请求超时（Promise.race；生产 timedFetch 另有 10s AbortController 兜底）；
 * - 429/5xx 共享重试（最多 2 次重试 = 3 次请求），优先遵守 Retry-After（秒或 HTTP-date，封顶 2s）；
 * - 401（或平台自定义鉴权失败，如 Meta error.code=190 / TikTok code=401xx）单次刷新重试；
 * - 错误消息只含适配器标签与 HTTP 状态码，绝不拼接 token / 请求体 / 响应体，杜绝凭据进日志。
 */
import type { SourceFetchContext, SourceFetchInit, SourceFetchResponse } from "../types";

/** 每个适配器单次 fetchCosts 最多翻页数：与 8s 调度 job 预算配合，避免无界串行请求。 */
export const ADAPTER_MAX_PAGES = 3;
/** 单次 HTTP 请求超时：小于调度器 8s 默认预算与 routes timedFetch 的 10s 硬超时。 */
export const ADAPTER_REQUEST_TIMEOUT_MS = 7_000;
const MAX_TRANSIENT_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 250;
const MAX_RETRY_DELAY_MS = 2_000;

/**
 * 传输层异常脱敏：fetch/URL 解析错误可能把完整 URL（含 OAuth query 里的 client_secret /
 * fb_exchange_token）带进 message，而 lastSyncSummary 会把错误截断后持久化/返回。
 * 只保留错误类别，抹掉 URL 与任何 query 值。
 */
export function redactTransportError(message: string): string {
  return message
    .replace(/https?:\/\/[^\s"'`)]+/gi, "[url]")
    .replace(/([?&](?:[a-z0-9_]+)=)[^&\s"'`)]*/gi, "$1[redacted]")
    .replace(
      /\b(access_token|refresh_token|client_secret|fb_exchange_token|token|secret|password)=([^&\s]+)/gi,
      "$1=[redacted]",
    );
}

export class AdapterHttpError extends Error {
  readonly status: number;

  constructor(label: string, status: number, reason?: string) {
    super(`${label} HTTP ${status}${reason ? ` (${reason})` : ""}`);
    this.name = "AdapterHttpError";
    this.status = status;
  }
}

export interface AdapterRequest {
  url: string;
  init?: SourceFetchInit;
}

export interface AdapterResponse {
  status: number;
  body: string;
}

export interface RetryOptions {
  /** 错误消息前缀（平台名），不含任何凭据。 */
  label: string;
  /** 401/鉴权失败时调用一次；返回 true 表示凭据已刷新，可重建请求重试。 */
  refreshAuth?: () => Promise<boolean>;
  /** 平台自定义鉴权失败判定；缺省仅 HTTP 401。 */
  isAuthFailure?: (status: number, body: string) => boolean;
  maxTransientRetries?: number;
  timeoutMs?: number;
}

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** 解析 JSON 响应体；空串视为 null（调用方按空数据处理），非法 JSON 抛可读错误（不泄漏原文）。 */
export function parseJsonBody(body: string, label: string): unknown {
  const trimmed = body.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    throw new Error(`${label} returned malformed JSON`);
  }
}

/** 拼接查询串：支持数组重复键（`metrics[]=a&metrics[]=b`），跳过 undefined。 */
export function buildQuery(
  params: Record<string, string | number | boolean | undefined | readonly (string | number)[]>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) search.append(key, String(item));
    } else {
      search.append(key, String(value));
    }
  }
  return search.toString();
}

function parseRetryAfterMs(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.min(Number(trimmed) * 1000, MAX_RETRY_DELAY_MS);
  const at = Date.parse(trimmed);
  if (Number.isFinite(at)) return Math.min(Math.max(0, at - Date.now()), MAX_RETRY_DELAY_MS);
  return undefined;
}

async function fetchWithTimeout(
  ctx: SourceFetchContext,
  req: AdapterRequest,
  opts: RetryOptions,
): Promise<SourceFetchResponse> {
  const timeoutMs = opts.timeoutMs ?? ctx.requestTimeoutMs ?? ADAPTER_REQUEST_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      ctx.fetch(req.url, req.init),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${opts.label} request timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith(opts.label)) throw e;
    const detail = e instanceof Error ? redactTransportError(e.message) : "network error";
    throw new Error(`${opts.label} request failed: ${detail}`, { cause: e });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 统一请求入口：`build` 每次尝试都重新构造请求（刷新 token 后自动带新凭据）。
 * 顺序：鉴权失败（单次刷新）→ 2xx 返回 → 429/5xx 退避重试 → 其他状态抛错。
 */
export async function requestWithRetry(
  ctx: SourceFetchContext,
  build: () => AdapterRequest,
  opts: RetryOptions,
): Promise<AdapterResponse> {
  const maxRetries = Math.max(0, opts.maxTransientRetries ?? MAX_TRANSIENT_RETRIES);
  const authFailure = opts.isAuthFailure ?? ((status: number) => status === 401);
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let transientTries = 0;
  let authRetried = false;
  for (;;) {
    const res = await fetchWithTimeout(ctx, build(), opts);
    const body = await res.text();
    if (authFailure(res.status, body)) {
      const canRefresh = Boolean(opts.refreshAuth) && !authRetried;
      authRetried = true;
      if (canRefresh && (await opts.refreshAuth!().catch(() => false))) continue;
      throw new AdapterHttpError(opts.label, res.status, "authentication failed");
    }
    if (res.ok) return { status: res.status, body };
    if ((res.status === 429 || res.status >= 500) && transientTries < maxRetries) {
      const delay =
        parseRetryAfterMs(res.headers?.get("retry-after")) ??
        Math.min(RETRY_BASE_DELAY_MS * 2 ** transientTries, MAX_RETRY_DELAY_MS);
      transientTries += 1;
      await sleep(delay);
      continue;
    }
    throw new AdapterHttpError(opts.label, res.status);
  }
}
