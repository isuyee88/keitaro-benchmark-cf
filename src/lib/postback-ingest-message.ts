/**
 * Zero-zod contract for `PostbackIngestMessageV1` (#1780 DO-RM-2a Slice 2.3c).
 *
 * Kept strictly free of `zod` and D1/analytics imports so Worker A (data plane)
 * can validate, construct, and enqueue postback messages without inflating its bundle.
 *
 * @module lib/postback-ingest-message
 */

export interface PostbackIngestMessageV1 {
  version: 1;
  messageId: string;
  receivedAt: string;
  clickId: string;
  conversionId?: string;
  status?: string;
  payout?: number;
  revenue?: number;
  currency?: string;
  campaignId?: string;
  offerId?: string;
  flowId?: string;
  landingId?: string;
  sourceId?: string;
  authNetworkId?: string;
  sourceIp?: string;
  rawQuery?: string;
}

export type PostbackIngestMode = "sync" | "queue";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(raw: Record<string, unknown>, key: string, maxLen: number): string | null {
  const value = raw[key];
  if (typeof value !== "string" || value.length < 1 || value.length > maxLen) return null;
  return value;
}

function readOptionalString(raw: Record<string, unknown>, key: string, maxLen: number): string | undefined | null {
  const value = raw[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > maxLen) return null;
  return value;
}

function readOptionalFiniteNumber(raw: Record<string, unknown>, key: string): number | undefined | null {
  const value = raw[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

const OPTIONAL_STRING_LIMITS = [
  ["conversionId", 128],
  ["status", 64],
  ["currency", 16],
  ["campaignId", 64],
  ["offerId", 64],
  ["flowId", 64],
  ["landingId", 64],
  ["sourceId", 64],
  ["authNetworkId", 64],
  ["sourceIp", 64],
  ["rawQuery", 4096],
] as const;

/**
 * Validates an unknown queue payload against `PostbackIngestMessageV1` without `zod`.
 * Returns `null` when any required field, length cap, or numeric bound is violated.
 */
export function parsePostbackIngestMessageV1(body: unknown): PostbackIngestMessageV1 | null {
  if (!isRecord(body) || body.version !== 1) return null;

  const messageId = readRequiredString(body, "messageId", 128);
  const receivedAt = readRequiredString(body, "receivedAt", 64);
  const clickId = readRequiredString(body, "clickId", 256);
  if (!messageId || !receivedAt || !clickId) return null;

  const payout = readOptionalFiniteNumber(body, "payout");
  const revenue = readOptionalFiniteNumber(body, "revenue");
  if (payout === null || revenue === null) return null;

  const msg: PostbackIngestMessageV1 = { version: 1, messageId, receivedAt, clickId };
  if (payout !== undefined) msg.payout = payout;
  if (revenue !== undefined) msg.revenue = revenue;

  for (const [key, maxLen] of OPTIONAL_STRING_LIMITS) {
    const val = readOptionalString(body, key, maxLen);
    if (val === null) return null;
    if (val !== undefined) msg[key] = val;
  }

  return msg;
}

/**
 * Resolves the postback ingestion mode flag (`POSTBACK_INGEST_MODE`).
 * Defaults safely to `"sync"` when unset or unrecognized.
 */
export function resolvePostbackIngestMode(raw: string | undefined): PostbackIngestMode {
  return raw?.trim().toLowerCase() === "queue" ? "queue" : "sync";
}
