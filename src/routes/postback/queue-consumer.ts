/**
 * PostbackIngestMessageV1 contract and Cloudflare Queue consumer for async postback ingestion (#1780 DO-RM-2a Slice 2.3).
 *
 * Batches up to 50 messages per single Analytics Engine SQL lookup, avoids duplicate 11-column backfill SQL,
 * and supports per-message ack/retry semantics without blocking the HTTP hot path.
 *
 * @module routes/postback/queue-consumer
 */

import { z } from "zod";
import { queryAeSql, type AeSqlEnv } from "../../lib/ae";
import type { Env } from "../../types";

export const POSTBACK_QUEUE_BATCH_MAX_SIZE = 50;

export const postbackIngestMessageV1Schema = z.object({
  version: z.literal(1),
  messageId: z.string().min(1).max(128),
  receivedAt: z.string().min(1).max(64),
  clickId: z.string().min(1).max(256),
  conversionId: z.string().min(1).max(128).optional(),
  status: z.string().max(64).optional(),
  payout: z.number().finite().optional(),
  revenue: z.number().finite().optional(),
  currency: z.string().max(16).optional(),
  campaignId: z.string().max(64).optional(),
  offerId: z.string().max(64).optional(),
  flowId: z.string().max(64).optional(),
  landingId: z.string().max(64).optional(),
  sourceId: z.string().max(64).optional(),
  authNetworkId: z.string().max(64).optional(),
  sourceIp: z.string().max(64).optional(),
  rawQuery: z.string().max(4096).optional(),
});

export type PostbackIngestMessageV1 = z.infer<typeof postbackIngestMessageV1Schema>;

export interface PostbackAeLookupRow {
  click_id: string;
  campaign_id?: string | null;
  offer_id?: string | null;
  flow_id?: string | null;
  landing_id?: string | null;
  source_id?: string | null;
  country?: string | null;
  device?: string | null;
  os?: string | null;
  browser?: string | null;
  ua?: string | null;
  fbc?: string | null;
  fbp?: string | null;
  ttclid?: string | null;
  event_source_url?: string | null;
}

export interface PostbackQueueConsumerDeps {
  /** Override Analytics Engine batch SQL lookup for unit testing. */
  lookupAeBatch?: (env: Env, clickIds: readonly string[]) => Promise<Map<string, PostbackAeLookupRow>>;
  /** Persist a single enriched postback message atomically into D1 (conversions + attribution + context). */
  persistMessage: (
    env: Env,
    msg: PostbackIngestMessageV1,
    aeRow: PostbackAeLookupRow | null,
  ) => Promise<{ ok: true } | { ok: false; retryable: boolean; error: string }>;
}

/**
 * Escapes a clickId string for inclusion in an Analytics Engine SQL IN(...) literal.
 */
function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Builds a single batched Analytics Engine SQL query for up to 50 click IDs.
 */
export function buildBatchedAeClickLookupSql(clickIds: readonly string[]): string {
  const unique = Array.from(new Set(clickIds.map((id) => id.trim()).filter(Boolean))).slice(
    0,
    POSTBACK_QUEUE_BATCH_MAX_SIZE,
  );
  const inClause = unique.map(sqlStringLiteral).join(", ");
  return [
    "SELECT",
    "  index1 AS click_id,",
    "  blob1 AS campaign_id,",
    "  blob2 AS offer_id,",
    "  blob3 AS flow_id,",
    "  blob4 AS landing_id,",
    "  blob5 AS source_id,",
    "  blob6 AS country,",
    "  blob7 AS device,",
    "  blob8 AS os,",
    "  blob9 AS browser,",
    "  blob19 AS ua,",
    "  blob20 AS event_source_url",
    "FROM CLICK_AE",
    `WHERE index1 IN (${inClause})`,
    `LIMIT ${unique.length}`,
  ].join(" ");
}

async function defaultLookupAeBatch(env: Env, clickIds: readonly string[]): Promise<Map<string, PostbackAeLookupRow>> {
  const result = new Map<string, PostbackAeLookupRow>();
  if (clickIds.length === 0) return result;
  const sql = buildBatchedAeClickLookupSql(clickIds);
  const rows = await queryAeSql<PostbackAeLookupRow>(env as unknown as AeSqlEnv, sql);
  for (const row of rows) {
    if (row.click_id) result.set(row.click_id, row);
  }
  return result;
}

/**
 * Consumes a Cloudflare Queue batch of `PostbackIngestMessageV1` payloads:
 * 1. Validates each message schema (invalid payloads are acked immediately to avoid poison loops).
 * 2. Executes at most one batched Analytics Engine SQL lookup for up to 50 unique click IDs.
 * 3. Calls `deps.persistMessage` per message with selective `ack()` or `retry()`.
 */
export async function handlePostbackIngestQueue(
  batch: MessageBatch<unknown>,
  env: Env,
  deps: PostbackQueueConsumerDeps,
): Promise<{ acked: number; retried: number; invalid: number }> {
  const validItems: Array<{ msg: Message<unknown>; payload: PostbackIngestMessageV1 }> = [];
  let invalid = 0;

  for (const msg of batch.messages) {
    const parsed = postbackIngestMessageV1Schema.safeParse(msg.body);
    if (!parsed.success) {
      msg.ack();
      invalid += 1;
      continue;
    }
    validItems.push({ msg, payload: parsed.data });
  }

  if (validItems.length === 0) return { acked: 0, retried: 0, invalid };

  let acked = 0;
  let retried = 0;

  for (let offset = 0; offset < validItems.length; offset += POSTBACK_QUEUE_BATCH_MAX_SIZE) {
    const chunk = validItems.slice(offset, offset + POSTBACK_QUEUE_BATCH_MAX_SIZE);
    const clickIds = chunk.map((item) => item.payload.clickId);
    const lookupFn = deps.lookupAeBatch ?? defaultLookupAeBatch;

    let aeMap: Map<string, PostbackAeLookupRow>;
    try {
      aeMap = await lookupFn(env, clickIds);
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: "postback_queue_ae_lookup_failed",
          count: chunk.length,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      for (const item of chunk) {
        item.msg.retry();
        retried += 1;
      }
      continue;
    }

    for (const item of chunk) {
      const aeRow = aeMap.get(item.payload.clickId) ?? null;
      try {
        const res = await deps.persistMessage(env, item.payload, aeRow);
        if (res.ok || !res.retryable) {
          item.msg.ack();
          acked += 1;
        } else {
          item.msg.retry();
          retried += 1;
        }
      } catch (error) {
        console.warn(
          JSON.stringify({
            event: "postback_queue_persist_failed",
            messageId: item.payload.messageId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
        item.msg.retry();
        retried += 1;
      }
    }
  }

  return { acked, retried, invalid };
}
