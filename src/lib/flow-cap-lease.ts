/**
 * Isolate-local flow-cap lease budget allocator (#1780 DO-RM-3 Slice 4a).
 *
 * Pre-allocates small bounded grants (5..50 clicks) per `(campaignId, flowId, window)`
 * in isolate memory so 95%+ of capped clicks admit locally with zero D1/DO writes,
 * while clamping tail grants to exact remaining quota to avoid overshoot.
 *
 * Strictly zero-`zod` and zero-DO so Worker A stays lean.
 *
 * @module lib/flow-cap-lease
 */

export const MIN_FLOW_CAP_LEASE_GRANT = 5;
export const MAX_FLOW_CAP_LEASE_GRANT = 50;
export const DEFAULT_FLOW_CAP_LEASE_TTL_MS = 15_000;
export const DEFAULT_FLOW_CAP_LEASE_MAX_ENTRIES = 512;

export interface FlowCapLeaseEntry {
  remaining: number;
  expiresAt: number;
}

/**
 * Computes the next lease grant size given the remaining quota for a flow window.
 * - Returns `0` when quota is exhausted.
 * - Returns exact `remaining` when below `MIN_FLOW_CAP_LEASE_GRANT` (no over-allocation).
 * - Otherwise takes 10% of remaining quota, clamped to `[5, 50]`.
 */
export function computeFlowCapLeaseGrant(remaining: number): number {
  if (!Number.isFinite(remaining) || remaining <= 0) return 0;
  const whole = Math.floor(remaining);
  if (whole < MIN_FLOW_CAP_LEASE_GRANT) return whole;
  const proportional = Math.floor(whole * 0.1);
  return Math.min(MAX_FLOW_CAP_LEASE_GRANT, Math.max(MIN_FLOW_CAP_LEASE_GRANT, proportional));
}

/**
 * Bounded isolate-local pool holding pre-allocated flow-cap click leases.
 */
export class FlowCapLeasePool {
  private readonly entries = new Map<string, FlowCapLeaseEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = DEFAULT_FLOW_CAP_LEASE_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  get size(): number {
    return this.entries.size;
  }

  /**
   * Attempts to consume 1 click from an active, non-expired isolate lease.
   * Returns `true` if admitted locally (0 remote writes), `false` when a fresh lease is needed.
   */
  tryConsume(key: string, nowMs = Date.now()): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (entry.expiresAt <= nowMs || entry.remaining <= 0) {
      this.entries.delete(key);
      return false;
    }
    entry.remaining -= 1;
    if (entry.remaining <= 0) this.entries.delete(key);
    return true;
  }

  /**
   * Stores or tops up a lease grant for `key`, evicting the oldest entry if the pool is full.
   */
  grant(key: string, count: number, ttlMs = DEFAULT_FLOW_CAP_LEASE_TTL_MS, nowMs = Date.now()): void {
    const safeCount = Math.floor(count);
    if (!Number.isFinite(safeCount) || safeCount <= 0 || ttlMs <= 0) return;

    const existing = this.entries.get(key);
    if (existing && existing.expiresAt > nowMs) {
      existing.remaining += safeCount;
      existing.expiresAt = Math.max(existing.expiresAt, nowMs + ttlMs);
      return;
    }

    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { remaining: safeCount, expiresAt: nowMs + ttlMs });
  }

  /**
   * Returns an unused click back to an active lease (e.g. when a downstream step aborts).
   */
  release(key: string, count = 1, nowMs = Date.now()): boolean {
    const safeCount = Math.floor(count);
    if (!Number.isFinite(safeCount) || safeCount <= 0) return false;
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAt <= nowMs) return false;
    entry.remaining += safeCount;
    return true;
  }

  /**
   * Invalidates all cached leases matching `prefix` (e.g. `${campaignId}:${flowId}:`).
   */
  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.entries.clear();
  }
}
