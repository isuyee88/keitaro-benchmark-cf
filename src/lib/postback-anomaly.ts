/**
 * Hourly conversion volume/revenue anomaly detection and CAPI auto-pause circuit breaker (#1749 Phase 4).
 *
 * Strictly preserves:
 * - No HMAC or IP allowlist gates on postback ingestion
 * - POSTBACK_STATUS_MODE=allow, POSTBACK_OPTIONAL_TID=true, and negative refund amounts
 *
 * @module lib/postback-anomaly
 */

import type { D1Database } from "@cloudflare/workers-types";
import { executeSql, queryOne } from "../infra/db";
import type { CapiPlatform } from "./capi/types";

export const POSTBACK_ANOMALY_STATE_KEY = "postback_anomaly_state";
export const CAPI_CIRCUIT_BREAKER_KEY = "capi_circuit_breaker";

export const DEFAULT_HOURLY_CONVERSION_SPIKE_THRESHOLD = 200;
export const DEFAULT_HOURLY_REVENUE_SPIKE_THRESHOLD = 5000;
export const DEFAULT_CAPI_CONSECUTIVE_FAILURE_THRESHOLD = 3;
export const DEFAULT_CAPI_PAUSE_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour

export interface HourlyConversionAnomalyInput {
  networkId: string | null;
  hourBucket: string; // e.g. "2026-12-20T05"
  conversionCount: number;
  revenueAmount: number; // may be negative for refunds
  spikeCountThreshold?: number;
  spikeRevenueThreshold?: number;
}

export interface HourlyConversionAnomalyResult {
  triggered: boolean;
  reasons: Array<"conversion_count_spike" | "revenue_spike">;
  networkId: string | null;
  hourBucket: string;
  conversionCount: number;
  revenueAmount: number;
  countThreshold: number;
  revenueThreshold: number;
}

export interface CapiCircuitBreakerState {
  pausedPlatforms: Partial<
    Record<CapiPlatform, { pausedAt: string; until: string; reason: string; failures: number }>
  >;
}

export const DEFAULT_CAPI_CIRCUIT_STATE: CapiCircuitBreakerState = {
  pausedPlatforms: {},
};

/** Evaluates single-hour conversion volume and revenue spikes (refunds never trigger spikes). */
export function evaluateHourlyConversionAnomaly(input: HourlyConversionAnomalyInput): HourlyConversionAnomalyResult {
  const countThreshold = input.spikeCountThreshold ?? DEFAULT_HOURLY_CONVERSION_SPIKE_THRESHOLD;
  const revenueThreshold = input.spikeRevenueThreshold ?? DEFAULT_HOURLY_REVENUE_SPIKE_THRESHOLD;
  const reasons: Array<"conversion_count_spike" | "revenue_spike"> = [];

  if (input.conversionCount > countThreshold) {
    reasons.push("conversion_count_spike");
  }
  // Negative amounts are refunds/chargebacks and must never trigger positive revenue spike alerts.
  if (input.revenueAmount > revenueThreshold) {
    reasons.push("revenue_spike");
  }

  return {
    triggered: reasons.length > 0,
    reasons,
    networkId: input.networkId,
    hourBucket: input.hourBucket,
    conversionCount: input.conversionCount,
    revenueAmount: input.revenueAmount,
    countThreshold,
    revenueThreshold,
  };
}

export async function readCapiCircuitBreakerState(db: D1Database): Promise<CapiCircuitBreakerState> {
  try {
    const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = ?", [
      CAPI_CIRCUIT_BREAKER_KEY,
    ]);
    if (!row?.value) return { pausedPlatforms: {} };
    const parsed = JSON.parse(row.value) as CapiCircuitBreakerState;
    return {
      pausedPlatforms:
        parsed?.pausedPlatforms && typeof parsed.pausedPlatforms === "object" ? parsed.pausedPlatforms : {},
    };
  } catch {
    return { pausedPlatforms: {} };
  }
}

export async function writeCapiCircuitBreakerState(db: D1Database, state: CapiCircuitBreakerState): Promise<void> {
  await executeSql(
    db,
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [CAPI_CIRCUIT_BREAKER_KEY, JSON.stringify(state)],
  );
}

export function isCapiPlatformPaused(state: CapiCircuitBreakerState, platform: CapiPlatform, nowMs: number): boolean {
  const entry = state.pausedPlatforms[platform];
  if (!entry) return false;
  const untilMs = Date.parse(entry.until);
  return Number.isFinite(untilMs) && nowMs < untilMs;
}

export async function recordCapiDispatchOutcome(
  db: D1Database,
  platform: CapiPlatform,
  ok: boolean,
  error: string | undefined,
  nowMs: number,
  options: {
    failureThreshold?: number;
    cooldownMs?: number;
    consecutiveFailures?: number;
  } = {},
): Promise<{ paused: boolean; consecutiveFailures: number; state: CapiCircuitBreakerState }> {
  const threshold = options.failureThreshold ?? DEFAULT_CAPI_CONSECUTIVE_FAILURE_THRESHOLD;
  const cooldownMs = options.cooldownMs ?? DEFAULT_CAPI_PAUSE_COOLDOWN_MS;
  const state = await readCapiCircuitBreakerState(db);

  if (ok) {
    if (state.pausedPlatforms[platform]) {
      delete state.pausedPlatforms[platform];
      await writeCapiCircuitBreakerState(db, state);
    }
    return { paused: false, consecutiveFailures: 0, state };
  }

  const prevFailures = options.consecutiveFailures ?? 0;
  const nextFailures = prevFailures + 1;
  if (nextFailures >= threshold) {
    const pausedAt = new Date(nowMs).toISOString();
    const until = new Date(nowMs + cooldownMs).toISOString();
    state.pausedPlatforms[platform] = {
      pausedAt,
      until,
      reason: (error ?? "capi-dispatch-failed").slice(0, 200),
      failures: nextFailures,
    };
    await writeCapiCircuitBreakerState(db, state);
    return { paused: true, consecutiveFailures: nextFailures, state };
  }

  return { paused: false, consecutiveFailures: nextFailures, state };
}
