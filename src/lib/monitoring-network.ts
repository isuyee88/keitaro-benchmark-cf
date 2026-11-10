import { isAllowedOutboundPostbackUrlTemplate } from "./outbound-url";

export const MONITORING_FETCH_TIMEOUT_MS = 5_000;
export const MONITORING_BODY_CAP = 64 * 1024;

export class MonitoringNetworkError extends Error {
  constructor(public readonly code: "unsafe-url" | "fetch-error" | "body-limit" | "redirect-blocked") {
    super(code);
  }
}

/** Monitoring accepts concrete public destinations, never URL templates or credentials. */
export function safeMonitoringUrl(value: string, httpsOnly = false): boolean {
  if (/[{}\s]/.test(value) || !isAllowedOutboundPostbackUrlTemplate(value)) return false;
  const url = new URL(value);
  if (httpsOnly && url.protocol !== "https:") return false;
  return url.hostname.includes(".") || url.hostname.startsWith("[");
}

async function readBoundedBody(response: Response, signal: AbortSignal): Promise<string> {
  if (Number(response.headers.get("content-length")) > MONITORING_BODY_CAP)
    throw new MonitoringNetworkError("body-limit");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let text = "";
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      length += value.byteLength;
      if (length > MONITORING_BODY_CAP) throw new MonitoringNetworkError("body-limit");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

/** One deadline covers headers and the entire streamed body, including stalled streams. */
export async function monitoringRequest(
  url: string,
  options: { readBody?: boolean; method?: "GET" | "POST"; body?: string; eventId?: string } = {},
): Promise<{ status: number; body: string }> {
  if (!safeMonitoringUrl(url)) throw new MonitoringNetworkError("unsafe-url");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new MonitoringNetworkError("fetch-error"));
    }, MONITORING_FETCH_TIMEOUT_MS);
  });
  const perform = async () => {
    const response = await fetch(url, {
      method: options.method ?? "GET",
      redirect: "manual",
      signal: controller.signal,
      ...(options.body
        ? {
            body: options.body,
            headers: { "content-type": "application/json", "idempotency-key": options.eventId ?? "" },
          }
        : {}),
    });
    if (controller.signal.aborted) {
      void response.body?.cancel().catch(() => {});
      throw new MonitoringNetworkError("fetch-error");
    }
    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      throw new MonitoringNetworkError("redirect-blocked");
    }
    if (!options.readBody) {
      void response.body?.cancel().catch(() => {});
      return { status: response.status, body: "" };
    }
    try {
      return { status: response.status, body: await readBoundedBody(response, controller.signal) };
    } finally {
      if (!response.body?.locked) void response.body?.cancel().catch(() => {});
    }
  };
  try {
    return await Promise.race([perform(), timedOut]);
  } catch (error) {
    throw error instanceof MonitoringNetworkError ? error : new MonitoringNetworkError("fetch-error");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    controller.abort();
  }
}

/** Rotators return a URL/domain, or one unambiguous link; embedded scripts are never executed. */
export function extractMonitoringUrl(body: string): string | null {
  const trimmed = body.trim();
  if (trimmed && !/[\s<>"']/.test(trimmed)) {
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    if (safeMonitoringUrl(candidate, true)) return new URL(candidate).href;
  }
  const html = trimmed
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style|textarea)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "");
  const matches = [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/gi)];
  if (matches.length === 0 || matches.length > 16) return null;
  const values = matches.map((match) => match[1].replace(/&amp;/gi, "&"));
  if (values.some((value) => !safeMonitoringUrl(value, true))) return null;
  const unique = [...new Set(values.map((value) => new URL(value).href))];
  return unique.length === 1 ? unique[0] : null;
}
