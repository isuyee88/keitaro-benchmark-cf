/** Server-captured entry facts, independent of the later Offer/CTA attribution. */
export const CLICK_CONTEXT_VERSION = 1;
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
