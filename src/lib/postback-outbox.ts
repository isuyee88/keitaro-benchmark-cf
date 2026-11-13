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
  /** Opportunistic request work must not claim unrelated conversions. */
  conversionId?: string;
  /** Wall-clock budget for claims and outbound requests; Cron may omit it. */
  budgetMs?: number;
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

async function claimOne(
  db: D1Database,
  nowMs: number | undefined,
  timeoutMs: number,
  conversionId?: string,
): Promise<OutboxRow | null> {
  // Enqueue defaults use SQLite's clock. Do not compare those values with a different JS clock.
  const now = nowMs === undefined ? null : new Date(nowMs).toISOString();
  const leaseToken = crypto.randomUUID();
  const leaseMs = Math.max(timeoutMs * 2, 30_000);
  const leaseExpiresAt = nowMs === undefined ? null : new Date(nowMs + leaseMs).toISOString();
  return db
    .prepare(
      `UPDATE postback_outbox
       SET state = 'in_flight', lease_token = ?,
         lease_expires_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now',?)),
         attempts = attempts + 1, updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       WHERE id = (
         SELECT id FROM postback_outbox
         WHERE ((state = 'pending' AND available_at <= COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')))
            OR (state = 'in_flight' AND lease_expires_at <= COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))))
           AND (? IS NULL OR conversion_id = ?)
         ORDER BY id
         LIMIT 1
       )
       RETURNING id, conversion_id, target_index, method, url, body, entity_type, entity_id, attempts, lease_token`,
    )
    .bind(
      leaseToken,
      leaseExpiresAt,
      `+${leaseMs / 1000} seconds`,
      now,
      now,
      now,
      conversionId ?? null,
      conversionId ?? null,
    )
    .first<OutboxRow>();
}

export async function drainPostbackOutbox(
  db: D1Database,
  options: DrainPostbackOutboxOptions = {},
): Promise<DrainPostbackOutboxResult> {
  const now = options.now ?? Date.now;
  if (options.conversionId !== undefined && (!options.conversionId || options.conversionId.length > 512))
    throw new Error("Invalid outbox conversion scope");
  const budgetMs =
    options.budgetMs === undefined
      ? Infinity
      : Number.isFinite(options.budgetMs)
        ? Math.min(25_000, Math.max(0, options.budgetMs))
        : 0;
  const deadline = now() + budgetMs;
  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), 600_000)
    : DEFAULT_TIMEOUT_MS;
  const maxItems = Number.isFinite(options.maxItems ?? MAX_DRAIN_ITEMS)
    ? Math.min(Math.max(Math.trunc(options.maxItems ?? MAX_DRAIN_ITEMS), 0), MAX_DRAIN_ITEMS)
    : 0;
  const claimed: OutboxRow[] = [];

  for (let index = 0; index < maxItems; index += 1) {
    const claimAt = now();
    if (claimAt >= deadline) break;
    const row = await claimOne(
      db,
      options.now ? claimAt : undefined,
      Number.isFinite(budgetMs) ? budgetMs + timeoutMs : timeoutMs,
      options.conversionId,
    );
    if (!row) break;
    claimed.push(row);
  }

  const results = await Promise.all(
    claimed.map(async (row): Promise<PostbackResult> => {
      // Older versions persisted an inbound callback reference as an outbound target.
      // Keep those tasks for audit, but prevent Cron, replays and manual retries from sending them.
      if (row.entity_type === "network_id") {
        const update = await db
          .prepare(
            `UPDATE postback_outbox SET state='failed', last_error='callback_reference_not_outbound',
            lease_token=NULL, lease_expires_at=NULL, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE id=? AND state='in_flight' AND lease_token=?`,
          )
          .bind(row.id, row.lease_token)
          .run();
        return {
          url: row.url,
          method: row.method,
          latency: 0,
          attempts: row.attempts,
          entityType: "network_id",
          entityId: row.entity_id ?? undefined,
          error: "callback_reference_not_outbound",
          queueState: Number(update.meta?.changes ?? 0) === 1 ? "failed" : "lease_lost",
        };
      }
      const remainingMs = Math.min(timeoutMs, deadline - now());
      if (remainingMs <= 0) {
        const update = await db
          .prepare(
            `UPDATE postback_outbox
          SET state = 'pending', lease_token = NULL, lease_expires_at = NULL, attempts = attempts - 1
          WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
          )
          .bind(row.id, row.lease_token)
          .run();
        return {
          url: row.url,
          method: row.method,
          latency: 0,
          attempts: row.attempts - 1,
          error: "Background delivery budget exhausted",
          queueState: Number(update.meta?.changes ?? 0) === 1 ? "deferred" : "lease_lost",
        };
      }
      const request: PostbackRequest = {
        url: row.url,
        method: row.method,
        body: row.body ?? undefined,
        idempotencyKey: `${row.conversion_id}:${row.target_index}`,
      };
      const [result] = await sendPostbackRequests([request], remainingMs, 0);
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
                 last_status = ?, last_error = NULL,
                 delivered_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                 updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
          )
          .bind(
            result.status,
            options.now ? finishedAt : null,
            options.now ? finishedAt : null,
            row.id,
            row.lease_token,
          )
          .run();
        return {
          ...result,
          ...owner,
          attempts: row.attempts,
          queueState: Number(update.meta?.changes ?? 0) === 1 ? "delivered" : "lease_lost",
        };
      }

      const retryable =
        result.error !== "invalid_outbound_url" &&
        (result.status === undefined ||
          result.status === 408 ||
          result.status === 425 ||
          result.status === 429 ||
          result.status >= 500);
      const terminal = !retryable || row.attempts >= MAX_ATTEMPTS;
      const nextAttempt = new Date(finishedAtMs + retryDelayMs(row.attempts)).toISOString();
      const update = await db
        .prepare(
          `UPDATE postback_outbox
             SET state = ?, available_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now',?)),
                 lease_token = NULL, lease_expires_at = NULL,
                 last_status = ?, last_error = ?, updated_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             WHERE id = ? AND state = 'in_flight' AND lease_token = ?`,
        )
        .bind(
          terminal ? "failed" : "pending",
          options.now ? nextAttempt : null,
          `+${retryDelayMs(row.attempts) / 1000} seconds`,
          result.status ?? null,
          result.error ?? (result.status === undefined ? "network error" : `HTTP ${result.status}`),
          options.now ? finishedAt : null,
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
