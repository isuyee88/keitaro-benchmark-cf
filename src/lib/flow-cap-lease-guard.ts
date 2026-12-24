/**
 * Zero-zod, zero-DO isolate lease guard combining `FlowCapLeasePool`,
 * `acquireFlowCapLease`, and a bounded `flowCapExhaustedMemo` (#1780 DO-RM-3 Slice 4e).
 *
 * Hot-path behavior:
 * 1. If `bucketKey` has an active isolate lease, admit immediately (`0` D1/DO calls).
 * 2. If `bucketKey` is memoized as exhausted until `windowEndMs`, reject in O(1) (`0` D1/DO calls).
 * 3. Otherwise refill from `FlowCapLeaseStore` via conditional atomic upsert, memoizing exhaustion
 *    and admitting 1 click from the freshly granted lease.
 *
 * @module lib/flow-cap-lease-guard
 */

import { DEFAULT_FLOW_CAP_LEASE_TTL_MS, FlowCapLeasePool } from "./flow-cap-lease";
import { acquireFlowCapLease, type FlowCapLeaseStore } from "./flow-cap-lease-d1";

export const DEFAULT_FLOW_CAP_EXHAUSTED_MEMO_MAX = 512;

export interface FlowCapLeaseGuardInput {
  bucketKey: string;
  capLimit: number;
  windowEndMs: number;
  nowMs?: number;
  maxRetries?: number;
}

export type FlowCapLeaseAdmissionSource = "pool" | "refill" | "exhausted_memo" | "exhausted" | "conflict";

export interface FlowCapLeaseAdmissionResult {
  admitted: boolean;
  source: FlowCapLeaseAdmissionSource;
  granted?: number;
}

export interface FlowCapLeaseGuardOptions {
  pool?: FlowCapLeasePool;
  ttlMs?: number;
  maxExhaustedEntries?: number;
}

export interface FlowCapLeaseGuard {
  tryAdmitClick: (store: FlowCapLeaseStore, input: FlowCapLeaseGuardInput) => Promise<FlowCapLeaseAdmissionResult>;
  releaseClick: (bucketKey: string, nowMs?: number) => boolean;
  isExhaustedMemoized: (bucketKey: string, nowMs?: number) => boolean;
  clearBucket: (bucketKey: string) => void;
  clearAll: () => void;
}

function setBoundedMemo(memo: Map<string, number>, key: string, expiresAt: number, maxEntries: number): void {
  if (memo.has(key)) {
    memo.set(key, expiresAt);
    return;
  }
  if (memo.size >= maxEntries) {
    const oldest = memo.keys().next().value;
    if (oldest !== undefined) memo.delete(oldest);
  }
  memo.set(key, expiresAt);
}

/**
 * Creates a bounded isolate-local flow-cap lease guard ready to replace DO checks in `flow-cap.ts`.
 */
export function createFlowCapLeaseGuard(options: FlowCapLeaseGuardOptions = {}): FlowCapLeaseGuard {
  const pool = options.pool ?? new FlowCapLeasePool();
  const ttlMs = options.ttlMs ?? DEFAULT_FLOW_CAP_LEASE_TTL_MS;
  const maxExhaustedEntries = Math.max(
    1,
    Math.floor(options.maxExhaustedEntries ?? DEFAULT_FLOW_CAP_EXHAUSTED_MEMO_MAX),
  );
  const exhaustedMemo = new Map<string, number>();

  function isExhaustedMemoized(bucketKey: string, nowMs = Date.now()): boolean {
    const until = exhaustedMemo.get(bucketKey);
    if (until === undefined) return false;
    if (until <= nowMs) {
      exhaustedMemo.delete(bucketKey);
      return false;
    }
    return true;
  }

  async function tryAdmitClick(
    store: FlowCapLeaseStore,
    input: FlowCapLeaseGuardInput,
  ): Promise<FlowCapLeaseAdmissionResult> {
    const nowMs = input.nowMs ?? Date.now();
    if (pool.tryConsume(input.bucketKey, nowMs)) {
      return { admitted: true, source: "pool" };
    }

    if (isExhaustedMemoized(input.bucketKey, nowMs)) {
      return { admitted: false, source: "exhausted_memo" };
    }

    const acquired = await acquireFlowCapLease(store, {
      bucketKey: input.bucketKey,
      capLimit: input.capLimit,
      windowEndMs: input.windowEndMs,
      nowMs,
      maxRetries: input.maxRetries,
    });

    if (acquired.exhausted) {
      const memoUntil = Math.max(nowMs + 1, input.windowEndMs);
      setBoundedMemo(exhaustedMemo, input.bucketKey, memoUntil, maxExhaustedEntries);
      return { admitted: false, source: "exhausted" };
    }

    if (acquired.conflicted || acquired.granted <= 0) {
      return { admitted: false, source: "conflict" };
    }

    pool.grant(input.bucketKey, acquired.granted, ttlMs, nowMs);
    const consumed = pool.tryConsume(input.bucketKey, nowMs);
    return {
      admitted: consumed,
      source: "refill",
      granted: acquired.granted,
    };
  }

  function releaseClick(bucketKey: string, nowMs = Date.now()): boolean {
    exhaustedMemo.delete(bucketKey);
    if (pool.release(bucketKey, 1, nowMs)) return true;
    pool.grant(bucketKey, 1, ttlMs, nowMs);
    return true;
  }

  return {
    tryAdmitClick,
    releaseClick,
    isExhaustedMemoized,
    clearBucket(bucketKey: string) {
      exhaustedMemo.delete(bucketKey);
      pool.invalidatePrefix(bucketKey);
    },
    clearAll() {
      exhaustedMemo.clear();
      pool.clear();
    },
  };
}
