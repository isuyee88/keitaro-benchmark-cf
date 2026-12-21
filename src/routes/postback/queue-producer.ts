/**
 * Zero-zod Cloudflare Queue producer for async postback ingestion (#1780 DO-RM-2a Slice 2.3d).
 *
 * When `POSTBACK_INGEST_MODE=queue` and `env.POSTBACK_QUEUE` is bound, Worker A enqueues
 * a `PostbackIngestQueuePayloadV1` with a configurable delay (default 10s so Analytics Engine
 * click rows become queryable) and returns HTTP 200 immediately without touching D1 or DOs.
 * On any binding absence or enqueue error, it fails safely back to the synchronous path.
 *
 * @module routes/postback/queue-producer
 */

import type { Env } from "../../types";

export const DEFAULT_POSTBACK_INGEST_DELAY_SEC = 10;
export const MAX_POSTBACK_INGEST_DELAY_SEC = 900;

export interface PostbackIngestQueuePayloadV1 {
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

export interface BuildPostbackQueuePayloadInput {
  clickId: string;
  messageId?: string;
  receivedAt?: string;
  conversionId?: string;
  status?: string;
  payout?: number;
  revenue?: number;
  currency?: string;
  authNetworkId?: string;
  sourceIp?: string;
  rawQuery?: string;
}

export type PostbackEnqueueResult =
  | { enqueued: true; messageId: string; delaySeconds: number }
  | { enqueued: false; reason: "disabled" | "unbound" | "send_failed"; error?: string };

/**
 * Resolves delaySeconds in `[0, MAX_POSTBACK_INGEST_DELAY_SEC]`.
 * Settings override (`overrideSeconds`) takes precedence over env `POSTBACK_INGEST_DELAY_SEC`.
 */
export function resolvePostbackIngestDelaySec(raw: string | undefined, overrideSeconds?: number): number {
  if (typeof overrideSeconds === "number" && Number.isFinite(overrideSeconds) && overrideSeconds >= 0) {
    return Math.min(Math.floor(overrideSeconds), MAX_POSTBACK_INGEST_DELAY_SEC);
  }
  if (raw === undefined || raw.trim() === "") return DEFAULT_POSTBACK_INGEST_DELAY_SEC;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_POSTBACK_INGEST_DELAY_SEC;
  return Math.min(Math.floor(parsed), MAX_POSTBACK_INGEST_DELAY_SEC);
}

/**
 * Returns true only when `POSTBACK_INGEST_MODE=queue` and `env.POSTBACK_QUEUE` is bound.
 */
export function isPostbackQueueModeEnabled(env: Pick<Env, "POSTBACK_INGEST_MODE" | "POSTBACK_QUEUE">): boolean {
  return env.POSTBACK_INGEST_MODE?.trim().toLowerCase() === "queue" && Boolean(env.POSTBACK_QUEUE);
}

/**
 * Builds a bounded `PostbackIngestQueuePayloadV1` message safe for Cloudflare Queues transport.
 */
export function buildPostbackQueuePayload(input: BuildPostbackQueuePayloadInput): PostbackIngestQueuePayloadV1 {
  const payload: PostbackIngestQueuePayloadV1 = {
    version: 1,
    messageId: (input.messageId?.trim() || crypto.randomUUID()).slice(0, 128),
    receivedAt: (input.receivedAt?.trim() || new Date().toISOString()).slice(0, 64),
    clickId: input.clickId.trim().slice(0, 256),
  };
  if (input.conversionId) payload.conversionId = input.conversionId.slice(0, 128);
  if (input.status) payload.status = input.status.slice(0, 64);
  if (typeof input.payout === "number" && Number.isFinite(input.payout)) payload.payout = input.payout;
  if (typeof input.revenue === "number" && Number.isFinite(input.revenue)) payload.revenue = input.revenue;
  if (input.currency) payload.currency = input.currency.slice(0, 16);
  if (input.authNetworkId) payload.authNetworkId = input.authNetworkId.slice(0, 64);
  if (input.sourceIp) payload.sourceIp = input.sourceIp.slice(0, 64);
  if (input.rawQuery) payload.rawQuery = input.rawQuery.slice(0, 4096);
  return payload;
}

/**
 * Attempts to enqueue an inbound postback into `POSTBACK_QUEUE`.
 * Never throws: returns `{ enqueued: false }` so callers can safely fall back to synchronous processing.
 */
export async function tryEnqueuePostbackIngest(
  env: Pick<Env, "POSTBACK_INGEST_MODE" | "POSTBACK_INGEST_DELAY_SEC" | "POSTBACK_QUEUE">,
  payload: PostbackIngestQueuePayloadV1,
  opts?: { delaySeconds?: number },
): Promise<PostbackEnqueueResult> {
  if (env.POSTBACK_INGEST_MODE?.trim().toLowerCase() !== "queue") {
    return { enqueued: false, reason: "disabled" };
  }
  if (!env.POSTBACK_QUEUE) {
    return { enqueued: false, reason: "unbound" };
  }
  const delaySeconds = resolvePostbackIngestDelaySec(env.POSTBACK_INGEST_DELAY_SEC, opts?.delaySeconds);
  try {
    await env.POSTBACK_QUEUE.send(payload, delaySeconds > 0 ? { delaySeconds } : undefined);
    return { enqueued: true, messageId: payload.messageId, delaySeconds };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      JSON.stringify({
        event: "postback_queue_enqueue_failed",
        messageId: payload.messageId,
        clickId: payload.clickId,
        error: message,
      }),
    );
    return { enqueued: false, reason: "send_failed", error: message };
  }
}
