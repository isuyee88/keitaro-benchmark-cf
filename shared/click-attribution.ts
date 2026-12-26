/**
 * @module shared/click-attribution
 * Versioned server-side click attribution contract stored in Durable Objects.
 */
import { isClickIdIdentity } from "./click-id";

/** Server-side attribution facts resolved from a short click reference. Never contains IP/UA/fingerprint. */
export const CLICK_ATTRIBUTION_VERSION = 1;
/** 默认归因窗口（7 天）。#930：窗口可配置，上限见 MAX。 */
export const CLICK_ATTRIBUTION_TTL_MS = 30 * 86400_000;
/** #930：归因窗口上限 90 天（Settings → Main attributionWindowMinutes 最大 129600）。 */
export const CLICK_ATTRIBUTION_MAX_WINDOW_MS = 90 * 86400_000;
/** 归因窗口下限（避免 0/负窗口产生永不过期记录）。 */
export const CLICK_ATTRIBUTION_MIN_WINDOW_MS = 60_000;
/** Per-shard safety cap; the attribution namespace starts at 65,536 shards. */
export const CLICK_ATTRIBUTION_MAX_PER_SHARD = 4096;
/** A record only carries configuration ids; anything larger is malformed. */
export const CLICK_ATTRIBUTION_MAX_BYTES = 2048;

const encoder = new TextEncoder();
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** Version 1 click attribution payload persisted per click ID. */
export interface ClickAttributionV1 {
  v: 1;
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string;
  landingId: string;
  sourceId: string;
  capturedAt: string;
  expiresAt: number;
}

/** Input fields required to construct a click attribution record. */
export interface ClickAttributionInput {
  clickId: string;
  campaignId: string;
  offerId?: string;
  flowId?: string;
  landingId?: string;
  sourceId?: string;
  capturedAt?: string;
}

/** What the Durable Object returns; the store wrapper adds "unavailable" on timeout/throw. */
export type ClickAttributionCapture = "captured" | "expired" | "capacity" | "invalid";
/** Result of looking up a click attribution record in storage. */
export type ClickAttributionLookup =
  { status: "captured"; record: ClickAttributionV1 } | { status: "pending" | "expired" };

function isField(value: unknown, allowEmpty: boolean): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    !CONTROL_CHARACTERS.test(value) &&
    (allowEmpty || value.length > 0)
  );
}

/**
 * Validates an existing record without recomputing its time fields, so the Durable Object can
 * preserve the first capturedAt/expiresAt on a CTA overwrite instead of extending the window.
 */
export function validateClickAttribution(value: unknown): ClickAttributionV1 | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (item.v !== CLICK_ATTRIBUTION_VERSION) return null;
  // #UnifiedClickId：clickId 身份可为统一 ID（2026-12-01 起）或历史 UUID（#567 之前及过渡期迁入的记录）。
  if (!isField(item.clickId, false) || !isClickIdIdentity(item.clickId)) return null;
  if (!isField(item.campaignId, false)) return null;
  if (!isField(item.offerId, true) || !isField(item.flowId, true)) return null;
  if (!isField(item.landingId, true) || !isField(item.sourceId, true)) return null;
  if (typeof item.capturedAt !== "string") return null;
  const captured = Date.parse(item.capturedAt);
  if (!Number.isFinite(captured)) return null;
  if (typeof item.expiresAt !== "number" || !Number.isFinite(item.expiresAt)) return null;
  // #930：窗口可配置——放宽「必须恰为 7 天」为「在 1 分钟到 90 天上限之间」，保留 v1 读取与历史记录兼容。
  const windowMs = item.expiresAt - captured;
  if (windowMs < CLICK_ATTRIBUTION_MIN_WINDOW_MS || windowMs > CLICK_ATTRIBUTION_MAX_WINDOW_MS) return null;
  const record: ClickAttributionV1 = {
    v: CLICK_ATTRIBUTION_VERSION,
    clickId: item.clickId,
    campaignId: item.campaignId,
    offerId: item.offerId,
    flowId: item.flowId,
    landingId: item.landingId,
    sourceId: item.sourceId,
    capturedAt: item.capturedAt,
    expiresAt: item.expiresAt,
  };
  if (encoder.encode(JSON.stringify(record)).length > CLICK_ATTRIBUTION_MAX_BYTES) return null;
  return record;
}

/**
 * Builds and validates a `ClickAttributionV1` record with clamped attribution window bounds.
 * @param input - Click and entity identifiers.
 * @param windowMs - Attribution TTL in milliseconds (clamped between 1 min and 90 days).
 * @returns Validated attribution record.
 */
export function buildClickAttribution(
  input: ClickAttributionInput,
  /** #930：归因窗口（毫秒）。默认 7 天；上限钳到 90 天、下限钳到 1 分钟。 */
  windowMs: number = CLICK_ATTRIBUTION_TTL_MS,
): ClickAttributionV1 {
  const capturedAt = input.capturedAt ?? new Date().toISOString();
  // #930：非有限 windowMs（配置缺失/NaN）回落到默认 7 天，绝不让 expiresAt 变 NaN 击穿校验。
  const ttl = Number.isFinite(windowMs)
    ? Math.min(CLICK_ATTRIBUTION_MAX_WINDOW_MS, Math.max(CLICK_ATTRIBUTION_MIN_WINDOW_MS, windowMs))
    : CLICK_ATTRIBUTION_TTL_MS;
  const candidate: ClickAttributionV1 = {
    v: CLICK_ATTRIBUTION_VERSION,
    clickId: input.clickId,
    campaignId: input.campaignId,
    offerId: input.offerId ?? "",
    flowId: input.flowId ?? "",
    landingId: input.landingId ?? "",
    sourceId: input.sourceId ?? "",
    capturedAt,
    expiresAt: Date.parse(capturedAt) + ttl,
  };
  const record = validateClickAttribution(candidate);
  if (!record) throw new Error("invalid click attribution");
  return record;
}
