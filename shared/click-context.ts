/** Server-captured entry facts, independent of the later Offer/CTA attribution. */
export const CLICK_CONTEXT_VERSION = 1;
// #545 物理硬边界：归因/上下文记录在 DO 内保留 7 天。可配置归因窗口（settings max 43200 分钟 =
// 30 天）超过该边界时，DO 记录到期返回 expired；入站侧经 D1 派生归因（conversion_attribution，
// 仅已转化过的点击有行）在配置窗口内继续兜底，未转化过的点击返回显式 missing（attribution_
// context_expired）。首次转化超过 7 天的点击在物理上无法归因——属平台硬限制，不静默丢转化。
export const CLICK_CONTEXT_TTL_MS = 7 * 86400_000;
export const CLICK_CONTEXT_MAX_BYTES = 64 * 1024;
/** Safety cap for the seven-day online window; production throughput/capacity still need calibration. */
export const CLICK_CONTEXT_MAX_RECORDS_PER_SHARD = 1024;
export type ContextScalar = string | number | boolean;
export interface ContextProjectionOmission {
  field: string;
  reason: "oversize" | "serialization" | "not_projected";
}
/** #304 影子证据：bot_reason 是被明确白名单的字符串数组（见 click-context-store values()）。 */
export type ContextValue = ContextScalar | ContextProjectionOmission[] | readonly string[];
export interface ClickContext {
  schemaVersion: 1;
  clickId: string;
  campaignIds: string[];
  capturedAt: string;
  expiresAt: number;
  network: Record<string, ContextValue>;
  client: Record<string, ContextValue>;
  dimensions: Record<string, ContextValue>;
  subIds: string[];
  rawCf: Record<string, unknown> | null;
  rawCfStatus: "captured" | "absent" | "oversize" | "serialization_failed";
  payloadHash: string;
}
export type ClickContextLookup =
  { status: "captured"; context: ClickContext } | { status: "pending" | "not_linked" | "expired" | "unavailable" };
export type ClickContextCapture = {
  status: "captured" | "expired" | "conflict" | "unavailable" | "invalid" | "capacity";
};
export type ConversionContextState =
  "captured" | "pending" | "not_linked" | "expired" | "unavailable" | "legacy_unknown";
