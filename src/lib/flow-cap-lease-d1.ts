/**
 * Zero-zod, zero-DO lease acquisition coordinator for flow-cap quota leases (#1780 DO-RM-3 Slice 4c).
 *
 * Exports the canonical D1 SQL statements (for `src/infra/db/` facade wiring) plus a pure
 * `acquireFlowCapLease` coordinator that delegates reads/conditional atomic increments to a
 * `FlowCapLeaseStore` adapter and clamps grants (5..50 or exact tail) via `computeFlowCapLeaseGrant`.
 *
 * @module lib/flow-cap-lease-d1
 */

import { computeFlowCapLeaseGrant } from "./flow-cap-lease";

export const FLOW_CAP_LEASE_READ_SQL =
  "SELECT leased_count, cap_limit, window_end_ms FROM flow_cap_leases WHERE bucket_key = ? LIMIT 1";

export const FLOW_CAP_LEASE_ACQUIRE_SQL = `INSERT INTO flow_cap_leases (bucket_key, leased_count, cap_limit, window_end_ms, updated_at_ms)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(bucket_key) DO UPDATE SET
  leased_count = flow_cap_leases.leased_count + excluded.leased_count,
  cap_limit = excluded.cap_limit,
  window_end_ms = excluded.window_end_ms,
  updated_at_ms = excluded.updated_at_ms
WHERE flow_cap_leases.leased_count + excluded.leased_count <= excluded.cap_limit`;

export interface FlowCapLeaseRow {
  leased_count: number;
  cap_limit: number;
  window_end_ms: number;
}

export interface FlowCapLeaseWriteParams {
  bucketKey: string;
  grant: number;
  capLimit: number;
  windowEndMs: number;
  nowMs: number;
}

/** Storage adapter implemented via `src/infra/db/` facade so business logic never calls `.prepare()`. */
export interface FlowCapLeaseStore {
  readLease: (bucketKey: string) => Promise<FlowCapLeaseRow | null>;
  tryIncrementLease: (params: FlowCapLeaseWriteParams) => Promise<number>;
}

export interface AcquireFlowCapLeaseInput {
  bucketKey: string;
  capLimit: number;
  windowEndMs: number;
  nowMs?: number;
  maxRetries?: number;
}

export type AcquireFlowCapLeaseResult =
  | { granted: number; exhausted: false; conflicted: false; remaining: number }
  | { granted: 0; exhausted: true; conflicted: false; remaining: 0 }
  | { granted: 0; exhausted: false; conflicted: true; remaining: number };

function normalizeCapLimit(capLimit: number): number {
  if (!Number.isFinite(capLimit) || capLimit <= 0) return 0;
  return Math.floor(capLimit);
}

async function tryAcquireOnce(
  store: FlowCapLeaseStore,
  bucketKey: string,
  safeCapLimit: number,
  windowEndMs: number,
  nowMs: number,
): Promise<AcquireFlowCapLeaseResult> {
  const row = await store.readLease(bucketKey);
  const currentLeased = row ? Math.max(0, Math.floor(row.leased_count)) : 0;
  const remaining = Math.max(0, safeCapLimit - currentLeased);
  if (remaining <= 0) {
    return { granted: 0, exhausted: true, conflicted: false, remaining: 0 };
  }

  const grant = computeFlowCapLeaseGrant(remaining);
  if (grant <= 0) {
    return { granted: 0, exhausted: true, conflicted: false, remaining: 0 };
  }

  const changes = await store.tryIncrementLease({
    bucketKey,
    grant,
    capLimit: safeCapLimit,
    windowEndMs,
    nowMs,
  });

  if (changes > 0) {
    return {
      granted: grant,
      exhausted: false,
      conflicted: false,
      remaining: Math.max(0, remaining - grant),
    };
  }

  return { granted: 0, exhausted: false, conflicted: true, remaining };
}

/**
 * Acquires a bounded lease grant with conditional atomic upsert semantics and optional retry.
 */
export async function acquireFlowCapLease(
  store: FlowCapLeaseStore,
  input: AcquireFlowCapLeaseInput,
): Promise<AcquireFlowCapLeaseResult> {
  const safeCapLimit = normalizeCapLimit(input.capLimit);
  if (safeCapLimit <= 0) {
    return { granted: 0, exhausted: true, conflicted: false, remaining: 0 };
  }

  const nowMs = input.nowMs ?? Date.now();
  const maxRetries = Math.max(0, Math.min(3, Math.floor(input.maxRetries ?? 1)));
  let lastResult: AcquireFlowCapLeaseResult = {
    granted: 0,
    exhausted: false,
    conflicted: true,
    remaining: safeCapLimit,
  };

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    lastResult = await tryAcquireOnce(store, input.bucketKey, safeCapLimit, input.windowEndMs, nowMs);
    if (!lastResult.conflicted) return lastResult;
  }

  return lastResult;
}
