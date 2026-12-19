/**
 * @module web/src/lib/safe-error
 * Safe user-facing error copy helper (#1644 P1): prevents raw internal stack traces, SQL/D1 errors,
 * or 5xx upstream messages from leaking into UI alerts while preserving concise 4xx validation messages.
 */
import { ApiError } from "./api";

const INTERNAL_LEAK_RE =
  /\b(D1_ERROR|SQLITE_[A-Z0-9_]+|SQLSTATE|TypeError|ReferenceError|SyntaxError|ECONNREFUSED|ETIMEDOUT|fetch failed|NetworkError|Unexpected token)\b|\n\s+at\s+/i;

const MAX_SAFE_MESSAGE_LEN = 200;

const STATUS_COPY: Record<number, string> = {
  401: "Session expired. Please sign in again.",
  403: "You do not have permission to perform this action.",
  404: "Requested resource was not found.",
  429: "Too many requests. Please wait a moment and try again.",
};

function cleanText(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SAFE_MESSAGE_LEN || INTERNAL_LEAK_RE.test(trimmed)) return null;
  return trimmed;
}

function formatApiError(error: ApiError, fallback: string): string {
  if (STATUS_COPY[error.status]) return STATUS_COPY[error.status];
  if (error.status >= 500) return "Server error. Please try again later.";
  const safe = cleanText(error.message);
  if (safe) return safe;
  return error.status === 409 ? "Conflict with current state. Refresh and try again." : fallback;
}

/**
 * Formats an unknown error into a safe, user-facing string.
 * - Maps HTTP status codes (401/403/404/409/429/5xx) to standard safe copy.
 * - Never exposes raw 5xx payloads, stack traces, or internal DB/network exception strings.
 * - Preserves concise non-leaking 4xx validation messages when present.
 */
export function safeErrorMessage(error: unknown, fallback = "Request failed. Please try again."): string {
  if (error instanceof ApiError) return formatApiError(error, fallback);
  if (error instanceof Error) return cleanText(error.message) ?? fallback;
  if (typeof error === "string") return cleanText(error) ?? fallback;
  return fallback;
}
