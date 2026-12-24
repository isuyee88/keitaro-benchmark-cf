/**
 * PostbackIngestMessageV1 Cloudflare Queue consumer for async postback ingestion (#1780 DO-RM-2a Slice 2.3).
 *
 * Batches up to 50 messages per single Analytics Engine SQL lookup, avoids duplicate 11-column backfill SQL,
 * and supports per-message ack/retry semantics without blocking the HTTP hot path.
 *
 * @module routes/postback/queue-consumer
 */

import { clickAeDataset, clickAeTable } from "../../lib/ae-dataset";
import { parsePostbackIngestMessageV1, type PostbackIngestMessageV1 } from "../../lib/postback-ingest-message";
import { queryReport } from "../../lib/report";
import type { Env } from "../../types";

export type { PostbackIngestMessageV1 };

export const POSTBACK_QUEUE_BATCH_MAX_SIZE = 50;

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

/** AE lookback window in days for batched postback attribution lookups. */
const AE_LOOKBACK_DAYS = 90;

/**
 * Builds a single parameterized Analytics Engine SQL query for up to 50 click IDs.
 */
export function buildBatchedAeClickLookupQuery(
  clickIds: readonly string[],
  environment?: string,
  sinceIso?: string,
): { sql: string; params: Record<string, string> } {
  const unique = Array.from(new Set(clickIds.map((id) => id.trim()).filter(Boolean))).slice(
    0,
    POSTBACK_QUEUE_BATCH_MAX_SIZE,
  );
  const since = sinceIso ?? new Date(Date.now() - AE_LOOKBACK_DAYS * 24 * 3600_000).toISOString();
  const params: Record<string, string> = { since };
  const slots = unique.map((id, index) => {
    params[`id${index}`] = id;
    return `$id${index}`;
  });
  const sql = [
    "SELECT",
    "  blob1 AS click_id,",
    "  index1 AS campaign_id,",
    "  blob2 AS offer_id,",
    "  blob3 AS flow_id,",
    "  blob4 AS landing_id,",
    "  blob5 AS source_id,",
    "  blob6 AS country,",
    "  blob7 AS device,",
    "  blob8 AS os,",
    "  blob9 AS browser,",
    "  blob19 AS req_ctx_json,",
    "  blob20 AS ctx_json",
    `FROM ${clickAeTable(clickAeDataset(environment))}`,
    `WHERE timestamp >= $since AND blob1 IN (${slots.join(", ")})`,
    `LIMIT ${unique.length}`,
  ].join(" ");
  return { sql, params };
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function firstNonEmpty(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

interface RawPostbackAeLookupRow extends PostbackAeLookupRow {
  req_ctx_json?: string | null;
  ctx_json?: string | null;
}

function hydrateAeLookupRow(raw: RawPostbackAeLookupRow): PostbackAeLookupRow {
  const reqCtx = parseJsonObject(raw.req_ctx_json);
  const ctx = parseJsonObject(raw.ctx_json);
  const headers = parseJsonObject(reqCtx.headers);
  return {
    click_id: raw.click_id,
    campaign_id: firstNonEmpty(raw.campaign_id),
    offer_id: firstNonEmpty(raw.offer_id),
    flow_id: firstNonEmpty(raw.flow_id),
    landing_id: firstNonEmpty(raw.landing_id),
    source_id: firstNonEmpty(raw.source_id),
    country: firstNonEmpty(raw.country),
    device: firstNonEmpty(raw.device),
    os: firstNonEmpty(raw.os),
    browser: firstNonEmpty(raw.browser),
    ua: firstNonEmpty(raw.ua, reqCtx.ua, headers["user-agent"], ctx.ua),
    fbc: firstNonEmpty(raw.fbc, ctx.fbc, reqCtx.fbc),
    fbp: firstNonEmpty(raw.fbp, ctx.fbp, reqCtx.fbp),
    ttclid: firstNonEmpty(raw.ttclid, ctx.ttclid, reqCtx.ttclid),
    event_source_url: firstNonEmpty(
      raw.event_source_url,
      ctx.eventSourceUrl,
      ctx.event_source_url,
      reqCtx.eventSourceUrl,
      reqCtx.referer,
    ),
  };
}

async function defaultLookupAeBatch(env: Env, clickIds: readonly string[]): Promise<Map<string, PostbackAeLookupRow>> {
  const result = new Map<string, PostbackAeLookupRow>();
  if (clickIds.length === 0 || !env.ANALYTICS_SQL) return result;
  const query = buildBatchedAeClickLookupQuery(clickIds, env.ENVIRONMENT);
  const rows = await queryReport<RawPostbackAeLookupRow>(env.ANALYTICS_SQL, query);
  for (const row of rows) {
    if (row.click_id) result.set(row.click_id, hydrateAeLookupRow(row));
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
    const payload = parsePostbackIngestMessageV1(msg.body);
    if (!payload) {
      msg.ack();
      invalid += 1;
      continue;
    }
    validItems.push({ msg, payload });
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
