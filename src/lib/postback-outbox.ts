import type { D1Database } from "@cloudflare/workers-types";
import { sendPostbackRequests, type PostbackRequest, type PostbackResult } from "./postback-outbound";

interface OutboxRow {
  id: number;
  conversion_id: string;
  target_index: number;
  method: "GET" | "POST";
  url: string;
  body: string | null;
  entity_type: "campaign_id" | "source_id" | "network_id" | null;
  entity_id: string | null;
  attempts: number;
  lease_token: string;
}

export interface DrainPostbackOutboxOptions {
  now?: () => number;
  timeoutMs?: number;
  maxItems?: number;
}

export interface DrainPostbackOutboxResult {
  attempted: number;
  delivered: number;
  failed: number;
  deferred: number;
  results: PostbackResult[];
}

const MAX_DRAIN_ITEMS = 25;
const MAX_ATTEMPTS = 8;
const DEFAULT_TIMEOUT_MS = 5000;

function retryDelayMs(attempts: number): number {
  return Math.min(15_000 * 2 ** Math.min(Math.max(attempts - 1, 0), 8), 60 * 60 * 1000);
}

async function claimOne(db: D1Database, nowMs: number, timeoutMs: number): Promise<OutboxRow | null> {
  const now = new Date(nowMs).toISOString();
  const leaseToken = crypto.randomUUID();
  const leaseExpiresAt = new Date(nowMs + Math.max(timeoutMs * 2, 30_000)).toISOString();
  return db
    .prepare(
      `UPDATE postback_outbox
       SET state = 'in_flight', lease_token = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
       WHERE id = (
         SELECT id FROM postback_outbox
         WHERE (state = 'pending' AND available_at <= ?)
            OR (state = 'in_flight' AND lease_expires_at <= ?)
         ORDER BY id
         LIMIT 1
       )
       RETURNING id, conversion_id, target_index, method, url, body, entity_type, entity_id, attempts, lease_token`,
    )
    .bind(leaseToken, leaseExpiresAt, now, now, now)
    .first<OutboxRow>();
}

export async function drainPostbackOutbox(
  db: D1Database,
  options: DrainPostbackOutboxOptions = {},
): Promise<DrainPostbackOutboxResult> {
  const now = options.now ?? Date.now;
  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), 600_000)
    : DEFAULT_TIMEOUT_MS;
  const maxItems = Math.min(Math.max(Math.trunc(options.maxItems ?? MAX_DRAIN_ITEMS), 1), MAX_DRAIN_ITEMS);
  const claimed: OutboxRow[] = [];

  for (let index = 0; index < maxItems; index += 1) {
    const row = await claimOne(db, now(), timeoutMs);
    if (!row) break;
    claimed.push(row);
  }

  const results = await Promise.all(
    claimed.map(async (row): Promise<PostbackResult> => {
      const request: PostbackRequest = {
        url: row.url,
        method: row.method,
        body: row.body ?? undefined,
        idempotencyKey: `${row.conversion_id}:${row.target_index}`,
      };
      const [result] = await sendPostbackRequests([request], timeoutMs, 0);
      const finishedAtMs = now();
      const finishedAt = new Date(finishedAtMs).toISOString();
      const delivered = result.status !== undefined && result.status >= 200 && result.status < 300;
      const owner = {
        entityType: row.entity_type ?? undefined,
        entityId: row.entity_id ?? undefined,
      };

      if (delivered) {
        const update = await db
          .prepare(
            `UPDATE postback_outbox
             SET state = 'delivered', lease_token = NULL, lease_expires_at = NULL,
                 last_status = ?, last_error = NULL, delivered_at = ?, updated_at = ?
             WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
          )
          .bind(result.status, finishedAt, finishedAt, row.id, row.lease_token)
          .run();
        return {
          ...result,
          ...owner,
          attempts: row.attempts,
          queueState: Number(update.meta?.changes ?? 0) === 1 ? "delivered" : "lease_lost",
        };
      }

      const retryable =
        result.status === undefined ||
        result.status === 408 ||
        result.status === 425 ||
        result.status === 429 ||
        result.status >= 500;
      const terminal = !retryable || row.attempts >= MAX_ATTEMPTS;
      const nextAttempt = new Date(finishedAtMs + retryDelayMs(row.attempts)).toISOString();
      const update = await db
        .prepare(
          `UPDATE postback_outbox
             SET state = ?, available_at = ?, lease_token = NULL, lease_expires_at = NULL,
                 last_status = ?, last_error = ?, updated_at = ?
             WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
        )
        .bind(
          terminal ? "failed" : "pending",
          nextAttempt,
          result.status ?? null,
          result.error ?? (result.status === undefined ? "network error" : `HTTP ${result.status}`),
          finishedAt,
          row.id,
          row.lease_token,
        )
        .run();
      const updated = Number(update.meta?.changes ?? 0) === 1;
      return {
        ...result,
        ...owner,
        attempts: row.attempts,
        queueState: updated ? (terminal ? "failed" : "deferred") : "lease_lost",
      };
    }),
  );

  return {
    attempted: results.length,
    delivered: results.filter((item) => item.queueState === "delivered").length,
    failed: results.filter((item) => item.queueState === "failed").length,
    deferred: results.filter((item) => item.queueState === "deferred" || item.queueState === "lease_lost").length,
    results,
  };
}
