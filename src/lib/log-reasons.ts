// log-reasons.ts —— #298（Maintenance Logs 可解释性）：
// 「真实管线分支 → 稳定 reason code + 英文短文案」的唯一映射源。
// 原则（docs/evidence-gallery-implementation-2026-11-13.md V22）：
// - 只映射代码里实际存在的分支（click.ts / src/routes/postback.ts / postback-outbox.ts 写入的代码）；
// - 未覆盖的输入一律 unknown 兜底，不臆造步骤；
// - 本模块是纯函数，不触达网络与存储，便于逐分支单测。

/** 稳定 reason code → 英文短文案（对齐 Maintenance UI 现有英文风格）。 */
export const LOG_REASONS: Record<string, string> = {
  // —— 点击链路（src/routes/click.ts 的真实响应分支）——
  click_routed: "Click routed to offer or flow",
  click_not_served: "Click not served: no active campaign, flow or offer matched",
  click_invalid_token: "Click token missing or invalid",
  click_storage_unavailable: "Click routing storage unavailable",
  // —— 回传接收链路（src/routes/postback.ts 的真实响应分支）——
  postback_accepted: "Postback accepted",
  postback_status_ignored: "Postback ignored: missing or untrained status",
  postback_invalid_request: "Postback payload failed validation",
  postback_auth_failed: "Postback authentication failed",
  postback_attribution_conflict: "Postback rejected: attribution conflict",
  postback_invalid_click: "Postback click token failed verification",
  postback_rate_limited: "Postback rate limited",
  postback_write_unavailable: "Conversion write unavailable",
  postback_configuration_unavailable: "Outbound configuration lookup unavailable",
  // —— 通用请求分支（request-log.ts）——
  auth_required: "Authentication required",
  resource_not_found: "Resource not found",
  handler_error: "Request handler failed",
  request_succeeded: "Request completed",
  unmatched_route: "No route matched",
  // —— S2S 投递链路（postback-outbox.ts / outbound_fetch 记录的真实代码）——
  http_error: "Destination responded with a non-2xx status",
  timeout: "Delivery attempt timed out",
  network_error: "Network error while contacting the destination",
  delivery_error: "Delivery failed with an unclassified error",
  callback_reference_not_outbound: "Conversion is not linked to an outbound postback reference",
  invalid_outbound_url: "Configured postback URL is invalid",
  // —— 兜底：未知分支不臆造 ——
  unknown: "Unknown outcome",
};

export interface LogReason {
  code: string;
  text: string;
}

const reason = (code: string): LogReason => ({ code, text: LOG_REASONS[code] ?? LOG_REASONS.unknown });

const CLICK_ROUTE_PREFIX = "/c/";
const isClickRoute = (route: string) => route === "/c" || route.startsWith(CLICK_ROUTE_PREFIX);

/** 点击路由状态映射：200/302 已选路，404/422/503 分别命中文案，其余 unknown。 */
function clickRouteReason(status: number): LogReason {
  if (status < 400) return reason("click_routed"); // 200/302：已选路（含 do_nothing 空体）
  if (status === 404) return reason("click_not_served");
  if (status === 422) return reason("click_invalid_token");
  if (status === 503) return reason("click_storage_unavailable");
  return reason("unknown");
}

/** 回传路由状态映射：与 src/routes/postback.ts 的分支一一对应。 */
function postbackRouteReason(status: number): LogReason {
  if (status === 200) return reason("postback_accepted");
  // #1188 P0-1：缺 status / 未训练 status → 202 忽略（Keitaro 语义），不冒充 accepted。
  if (status === 202) return reason("postback_status_ignored");
  if (status === 400) return reason("postback_invalid_request");
  if (status === 401) return reason("postback_auth_failed");
  if (status === 409) return reason("postback_attribution_conflict");
  if (status === 422) return reason("postback_invalid_click");
  if (status === 429) return reason("postback_rate_limited");
  if (status === 502) return reason("postback_write_unavailable");
  if (status === 503) return reason("postback_configuration_unavailable");
  return reason("unknown");
}

/** 通用路由状态映射（非 click / 非 postback 的兜底）。 */
function genericStatusReason(status: number): LogReason {
  if (status === 401) return reason("auth_required");
  if (status === 404) return reason("resource_not_found");
  if (status >= 500) return reason("handler_error");
  if (status < 400) return reason("request_succeeded");
  return reason("unknown");
}

/**
 * 请求日志的分支映射：输入是响应完成后已知的事实（route 模板 + 状态码）。
 * 注意：这不是逐步选路 trace——404 等聚合分支的文案只描述该状态码下的真实分支族。
 */
export function requestLogReason(route: string, status: number): LogReason {
  if (route === "unmatched") return status === 404 ? reason("unmatched_route") : reason("unknown");
  if (isClickRoute(route)) return clickRouteReason(status);
  if (route === "/api/postback") return postbackRouteReason(status);
  return genericStatusReason(status);
}

/** S2S 错误代码：既有分类 + outbox 真实写入的 last_error 代码（此前被折叠为 delivery_error）。 */
export type S2SReasonError =
  | "http_error"
  | "timeout"
  | "network_error"
  | "delivery_error"
  | "callback_reference_not_outbound"
  | "invalid_outbound_url";

const isS2sReasonError = (value: unknown): value is S2SReasonError =>
  typeof value === "string" &&
  [
    "http_error",
    "timeout",
    "network_error",
    "delivery_error",
    "callback_reference_not_outbound",
    "invalid_outbound_url",
  ].includes(value);

/** 原始 last_error → 分类代码：outbox 历史上写入 "network error"（带空格），归一到 network_error。 */
function normalizeS2sError(error: unknown): S2SReasonError | null {
  if (error === "network error") return "network_error";
  return isS2sReasonError(error) ? error : null;
}

/**
 * 尝试历史（attempts）行的 reason：成功行无失败原因（null），失败行按真实错误代码解释。
 */
export function s2sAttemptReason(error: unknown, state: string): LogReason | null {
  if (state === "succeeded") return null;
  const normalized = normalizeS2sError(error);
  return normalized ? reason(normalized) : reason("unknown");
}

/**
 * 投递任务（queue）行的 reason：状态映射到真实管线阶段；失败/重试任务补充具体错误。
 * 状态语义来自 postback-log.ts 的 display_state（pending+attempts=0 → waiting 等）。
 */
export function s2sQueueReason(error: unknown, state: string): LogReason | null {
  if (state === "delivered") return null;
  if (state === "waiting") {
    // waiting = 尚未发生任何投递尝试，last_error 不代表本次任务的失败分支。
    return { code: "s2s_waiting", text: "Waiting for the first delivery attempt" };
  }
  if (state === "in_flight") return { code: "s2s_in_flight", text: "Delivery attempt in progress" };
  if (state === "retry_pending") {
    // retry_pending 只会因上一次尝试失败而出现：有具体错误则并排展示。
    const normalized = normalizeS2sError(error);
    return normalized
      ? { code: "s2s_retry_pending", text: `${reason(normalized).text}; a retry is scheduled` }
      : { code: "s2s_retry_pending", text: "Previous attempt failed; a retry is scheduled" };
  }
  if (state === "failed") {
    const normalized = normalizeS2sError(error);
    return normalized ? reason(normalized) : reason("unknown");
  }
  return reason("unknown");
}
