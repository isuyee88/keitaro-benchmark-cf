/**
 * @module shared/postback-log
 * Shared S2S postback task/attempt log types, filter constants, and pagination shapes.
 */
/** Valid lifecycle states for outbound S2S delivery tasks. */
export const TASK_STATES = ["waiting", "retry_pending", "in_flight", "delivered", "failed"] as const;
/** Valid outcome states for individual S2S HTTP delivery attempts. */
export const ATTEMPT_STATES = ["succeeded", "failed"] as const;
/** Entity ID column names associated with S2S postback tasks. */
export const ENTITY_TYPES = ["campaign_id", "source_id", "network_id"] as const;
/** Active S2S log view mode (`queue` or `attempts`). */
export type S2SView = "queue" | "attempts";
/** Unified S2S postback log row returned by the admin API. */
export interface S2SLogRow {
  id: number;
  createdAt: string;
  entityType: string | null;
  entityId: string | null;
  method: string | null;
  destination: string;
  status: number | null;
  // #298：扩展 outbox 真实写入的 last_error 代码，不再折叠进 delivery_error。
  error:
    | "timeout"
    | "network_error"
    | "http_error"
    | "delivery_error"
    | "callback_reference_not_outbound"
    | "invalid_outbound_url"
    | null;
  state: string;
  /** 真实分支的可读英文文案；成功/干净行缺省为 null（UI 显示 —）。 */
  reason?: string | null;
  attempts: number | null;
  queueState: string | null;
  conversionId?: string | null;
  clickId?: string | null;
  retryable?: boolean | null;
  terminal?: boolean | null;
  failureReason?: string | null;
  nextAttemptAt?: string | null;
  availableAt?: string;
  deliveredAt?: string | null;
  updatedAt?: string;
  latencyMs?: number | null;
}
/** Paginated S2S postback log API response. */
export interface S2SLogPage {
  ok: true;
  rows: S2SLogRow[];
  nextCursor: number | null;
  summary: Record<string, number>;
}

/** S2S 日志筛选器的共享空值；页面初始状态与悬停预取默认键只从这里取值。 */
export interface S2SLogFilter {
  since: string;
  until: string;
  entity_type: string;
  entity_id: string;
  state: string;
}

/** Default empty filter state for S2S log queries. */
export const EMPTY_S2S_LOG_FILTER: S2SLogFilter = {
  since: "",
  until: "",
  entity_type: "",
  entity_id: "",
  state: "",
};
