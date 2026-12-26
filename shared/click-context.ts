/**
 * @module shared/click-context
 * Entry-click context capture contract stored independently of later Offer/CTA attribution.
 */
/** Server-captured entry facts, independent of the later Offer/CTA attribution. */
export const CLICK_CONTEXT_VERSION = 1;
// #545 + PartnerBoost 长尾归因对齐：DO 点击上下文保留期升级至 30 天（与系统可配置归因窗口上限
// 43200 分钟 = 30 天一致），完整覆盖 Amazon Attribution 14 天与 DTC 30 天 Cookie 首次转化归因。
/** Hard 30-day retention TTL in milliseconds for Durable Object click context records. */
export const CLICK_CONTEXT_TTL_MS = 30 * 86400_000;
/** Maximum serialized byte size (64 KiB) for a single click context record. */
export const CLICK_CONTEXT_MAX_BYTES = 64 * 1024;
/** Safety cap for the 30-day online window per shard. */
export const CLICK_CONTEXT_MAX_RECORDS_PER_SHARD = 4096;
/** Primitive scalar value allowed in projected click context maps. */
export type ContextScalar = string | number | boolean;
/** Metadata describing a context field omitted during projection. */
export interface ContextProjectionOmission {
  field: string;
  reason: "oversize" | "serialization" | "not_projected";
}
/** #304 影子证据：bot_reason 是被明确白名单的字符串数组（见 click-context-store values()）。 */
export type ContextValue = ContextScalar | ContextProjectionOmission[] | readonly string[];
/** Full server-captured click context record for a click ID. */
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
/** Lookup result for a click context record. */
export type ClickContextLookup =
  { status: "captured"; context: ClickContext } | { status: "pending" | "not_linked" | "expired" | "unavailable" };
/** Capture outcome returned by the click context store. */
export type ClickContextCapture = {
  status: "captured" | "expired" | "conflict" | "unavailable" | "invalid" | "capacity";
};
/** Context availability state attached to conversion records. */
export type ConversionContextState =
  "captured" | "pending" | "not_linked" | "expired" | "unavailable" | "legacy_unknown";
