// system-log-meta.ts —— 系统日志行的可读视图（URL/转化标识/重试与丢失状态）。
// Metadata 是后端写入的自由 JSON：只读取明确字段，非法/旧格式一律降级为空，不虚构。

export interface SystemLogMeta {
  direction: string | null;
  conversionId: string | null;
  clickId: string | null;
  destinationUrls: string[];
  recorded: boolean | null;
  retryable: boolean | null;
  terminal: boolean | null;
  queueState: string | null;
  failureReason: string | null;
  nextAttemptAt: string | null;
  attempts: number | null;
  conversionStatus: string | null;
  revenue: number | null;
  payout: number | null;
  currency: string | null;
}

export interface SystemLogView {
  requestUrl: string;
  destinationUrl: string;
  conversionId: string;
  clickId: string;
  retryLabel: string;
  retryTone: "ok" | "error" | "warn" | "muted";
}

export type LogLabelResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

function label(
  t: LogLabelResolver | undefined,
  key: string,
  english: string,
  values?: Record<string, unknown>,
): string {
  return t ? t(`logs.system.${key}`, english, values) : english;
}

const EMPTY_META: SystemLogMeta = {
  direction: null,
  conversionId: null,
  clickId: null,
  destinationUrls: [],
  recorded: null,
  retryable: null,
  terminal: null,
  queueState: null,
  failureReason: null,
  nextAttemptAt: null,
  attempts: null,
  conversionStatus: null,
  revenue: null,
  payout: null,
  currency: null,
};

const CONVERSION_QUERY_KEYS = ["conversionId", "conversion_id", "tid", "transaction_id", "txid", "trans_id", "receipt"];
const CLICK_QUERY_KEYS = ["clickId", "click_id", "subid", "sub_id", "clickid", "subId"];

function text(value: unknown, maxLength = 512): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength ? value : null;
}

function bool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function queryValue(rawUrl: string | null, keys: string[]): string | null {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl, "https://log.invalid");
    for (const key of keys) {
      const value = url.searchParams.get(key)?.trim();
      if (value) return value;
    }
  } catch {
    return null;
  }
  return null;
}

export function parseSystemLogMeta(raw: string | null): SystemLogMeta {
  if (!raw) return { ...EMPTY_META, destinationUrls: [] };
  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return { ...EMPTY_META, destinationUrls: [] };
    parsed = value as Record<string, unknown>;
  } catch {
    return { ...EMPTY_META, destinationUrls: [] };
  }
  const destinationUrls = Array.isArray(parsed.destination_urls)
    ? parsed.destination_urls.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
  return {
    direction: text(parsed.direction, 32),
    conversionId: text(parsed.conversion_id ?? parsed.conversionId, 512),
    clickId: text(parsed.click_id ?? parsed.clickId, 512),
    destinationUrls,
    recorded: bool(parsed.recorded),
    retryable: bool(parsed.retryable),
    terminal: bool(parsed.terminal),
    queueState: text(parsed.queueState ?? parsed.queue_state, 32),
    failureReason: text(parsed.failure_reason ?? parsed.failureReason, 128),
    nextAttemptAt: text(parsed.next_attempt_at ?? parsed.nextAttemptAt, 64),
    attempts: numberOrNull(parsed.attempts),
    conversionStatus: text(parsed.conversion_status ?? parsed.conversionStatus, 128),
    revenue: numberOrNull(parsed.revenue),
    payout: numberOrNull(parsed.payout),
    currency: text(parsed.currency, 16),
  };
}

function isHttpSuccess(status: number | null, error: string | null): boolean {
  return error === null && status != null && status >= 200 && status < 300;
}

function isHttpFailure(status: number | null): boolean {
  return status != null && (status < 200 || status >= 300);
}

function retryScheduled(meta: SystemLogMeta, t?: LogLabelResolver) {
  return {
    label: meta.nextAttemptAt
      ? label(t, "retryScheduledAt", `Retry scheduled · ${meta.nextAttemptAt}`, { at: meta.nextAttemptAt })
      : label(t, "retryScheduled", "Retry scheduled"),
    tone: "warn" as const,
  };
}

function finalFailure(meta: SystemLogMeta, t?: LogLabelResolver) {
  const why = meta.failureReason
    ? meta.failureReason === "non_retryable_status"
      ? label(t, "reasonNotRetryable", "not retryable")
      : meta.failureReason === "max_attempts"
        ? label(t, "reasonRetriesExhausted", "retries exhausted")
        : meta.failureReason.replaceAll("_", " ")
    : null;
  const defaultWhy =
    meta.failureReason === "non_retryable_status"
      ? "not retryable"
      : meta.failureReason === "max_attempts"
        ? "retries exhausted"
        : meta.failureReason?.replaceAll("_", " ");
  return {
    label: why
      ? label(t, "finalFailure", `Final failure — ${defaultWhy ?? why}`, { why })
      : label(t, "finalFailureNoRetry", "Final failure — no further automatic retry"),
    tone: "error" as const,
  };
}

function outboundRetry(meta: SystemLogMeta, status: number | null, error: string | null, t?: LogLabelResolver) {
  if (meta.queueState === "delivered" || (meta.queueState === null && isHttpSuccess(status, error))) {
    return { label: label(t, "delivered", "Delivered"), tone: "ok" as const };
  }
  if (meta.queueState === "deferred" || meta.queueState === "lease_lost") {
    return retryScheduled(meta, t);
  }
  if (meta.queueState === "failed" || meta.terminal === true) {
    return finalFailure(meta, t);
  }
  if (meta.retryable === true) {
    return retryScheduled(meta, t);
  }
  if (error || isHttpFailure(status)) {
    return { label: label(t, "deliveryFailed", "Delivery failed"), tone: "error" as const };
  }
  return { label: "—", tone: "muted" as const };
}

function inboundRetry(action: string, meta: SystemLogMeta, t?: LogLabelResolver) {
  if (action === "inbound_ok" || meta.recorded === true)
    return { label: label(t, "recorded", "Recorded"), tone: "ok" as const };
  if (action === "ignored")
    return { label: label(t, "ignored", "Not recorded — ignored, no retry"), tone: "error" as const };
  if (action === "inbound_error" || meta.retryable === true) {
    return { label: label(t, "senderMayRetry", "Not recorded — sender may retry"), tone: "warn" as const };
  }
  if (action === "inbound_rejected" || meta.recorded === false) {
    return { label: label(t, "noRetry", "Not recorded — no retry"), tone: "error" as const };
  }
  return { label: "—", tone: "muted" as const };
}

export function deriveSystemLogView(
  row: {
    action: string;
    url: string | null;
    status: number | null;
    error: string | null;
    metadata: string | null;
  },
  t?: LogLabelResolver,
): SystemLogView {
  const meta = parseSystemLogMeta(row.metadata);
  const conversionId = meta.conversionId ?? queryValue(row.url, CONVERSION_QUERY_KEYS);
  const clickId = meta.clickId ?? queryValue(row.url, CLICK_QUERY_KEYS);
  const outbound = row.action === "outbound_fetch";
  const requestUrl = outbound ? "—" : (row.url ?? "—");
  const destinationUrl = outbound
    ? (row.url ?? "—")
    : meta.destinationUrls.length > 0
      ? meta.destinationUrls.join("\n")
      : "—";
  const retry = outbound ? outboundRetry(meta, row.status, row.error, t) : inboundRetry(row.action, meta, t);
  return {
    requestUrl,
    destinationUrl,
    conversionId: conversionId ?? "—",
    clickId: clickId ?? "—",
    retryLabel: retry.label,
    retryTone: retry.tone,
  };
}
