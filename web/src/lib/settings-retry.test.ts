// settings-retry.test.ts —— Issue #437: retry decision, backoff, error text.
import { describe, expect, it } from "vitest";

import { ApiError } from "./api";
import {
  MAX_RETRIES,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
  formatSettingsError,
  isRetryableError,
  retryDelayMs,
} from "./settings-retry";

describe("isRetryableError", () => {
  it("retries raw network failures and timeouts (status 0)", () => {
    expect(isRetryableError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryableError(new ApiError("请求超时（15000ms）", 0, "timeout"))).toBe(true);
  });

  it("retries server-side 5xx transient errors", () => {
    expect(isRetryableError(new ApiError("HTTP 502", 502))).toBe(true);
    expect(isRetryableError(new ApiError("HTTP 503", 503))).toBe(true);
  });

  it("does not retry stable 4xx contract errors", () => {
    expect(isRetryableError(new ApiError("HTTP 400", 400))).toBe(false);
    expect(isRetryableError(new ApiError("HTTP 401", 401))).toBe(false);
    expect(isRetryableError(new ApiError("not found", 404))).toBe(false);
  });

  it("retries arbitrary unknown throws defensively", () => {
    expect(isRetryableError("string error")).toBe(true);
    expect(isRetryableError(undefined)).toBe(true);
    expect(isRetryableError(new Error("boom"))).toBe(true);
  });
});

describe("retryDelayMs (exponential backoff)", () => {
  it("grows exponentially from the base and is capped", () => {
    expect(retryDelayMs(0)).toBe(RETRY_BASE_DELAY_MS);
    expect(retryDelayMs(1)).toBe(RETRY_BASE_DELAY_MS * 2);
    expect(retryDelayMs(2)).toBe(RETRY_BASE_DELAY_MS * 4);
    // Beyond the cap rounds to the max.
    const capped = retryDelayMs(20);
    expect(capped).toBe(RETRY_MAX_DELAY_MS);
    expect(capped).toBeLessThanOrEqual(RETRY_MAX_DELAY_MS);
  });

  it("never returns a delay beyond the cap for any retry within MAX_RETRIES", () => {
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      expect(retryDelayMs(attempt)).toBeLessThanOrEqual(RETRY_MAX_DELAY_MS);
    }
  });
});

describe("formatSettingsError", () => {
  it("explains a timeout instead of leaking raw fetch text", () => {
    expect(formatSettingsError(new ApiError("请求超时（15000ms）", 0, "timeout"))).toContain("超时");
  });

  it("explains server 5xx failures with the status", () => {
    expect(formatSettingsError(new ApiError("HTTP 502", 502))).toContain("502");
  });

  it("keeps the server contract message for stable 4xx errors", () => {
    expect(formatSettingsError(new ApiError("validation failed", 400))).toBe("设置加载失败：validation failed");
  });

  it("gives a friendly offline message for raw network failures", () => {
    expect(formatSettingsError(new TypeError("Failed to fetch"))).toContain("无法连接服务器");
  });
});
