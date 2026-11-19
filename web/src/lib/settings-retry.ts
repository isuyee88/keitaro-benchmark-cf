// settings-retry.ts —— Issue #437: transient settings load failures.
// Pure helpers for the /settings/* query retry policy and user-facing errors.
// Kept free of browser APIs so vitest runs them in Node.
import { ApiError } from "./api";

/** Max automatic retries for a transient settings fetch (exponential backoff). */
export const MAX_RETRIES = 3;

/** Base backoff in ms; each retry doubles it up to RETRY_MAX_DELAY_MS. */
export const RETRY_BASE_DELAY_MS = 500;
export const RETRY_MAX_DELAY_MS = 8_000;

/**
 * True when the fetch may succeed on retry: network flake, request timeout (status 0),
 * or server-side failure (5xx). A 4xx is a stable contract error (auth/validation);
 * retrying it adds load without a chance of success.
 */
export function isRetryableError(error: unknown): boolean {
  if (error instanceof ApiError) {
    // status 0 = request timed out (see api.ts). 5xx = server transient.
    return error.status === 0 || error.status >= 500;
  }
  // Raw network failure (TypeError "Failed to fetch", AbortError, timeouts) -> retry.
  return true;
}

/** Exponential backoff delay for the given retry attempt (0-based), capped. */
export function retryDelayMs(attempt: number): number {
  const delay = RETRY_BASE_DELAY_MS * 2 ** attempt;
  return Math.min(delay, RETRY_MAX_DELAY_MS);
}

/** User-facing message for a failed settings load (no raw "Failed to fetch"). */
export function formatSettingsError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return "请求超时，请检查网络连接后重试。";
    if (error.status === 401) return "登录状态已失效，请刷新页面重新登录。";
    if (error.status >= 500) return `服务器暂时不可用（HTTP ${error.status}），请稍后重试。`;
    return `设置加载失败：${error.message}`;
  }
  return "无法连接服务器，设置加载失败。请检查网络后点击重试。";
}
