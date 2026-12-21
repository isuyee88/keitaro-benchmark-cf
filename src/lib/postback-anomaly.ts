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
import { executeSql, queryAll, queryOne } from "../infra/db";
import type { CapiPlatform } from "./capi/types";

export const POSTBACK_ANOMALY_STATE_KEY = "postback_anomaly_state";
export const CAPI_CIRCUIT_BREAKER_KEY = "capi_circuit_breaker";
export const NETWORK_ANOMALY_PAUSE_KEY = "postback_network_anomaly_pause";

export const DEFAULT_HOURLY_CONVERSION_SPIKE_THRESHOLD = 200;
export const DEFAULT_HOURLY_REVENUE_SPIKE_THRESHOLD = 5000;
export const DEFAULT_CAPI_CONSECUTIVE_FAILURE_THRESHOLD = 3;
export const DEFAULT_CAPI_PAUSE_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour

export interface HourlyConversionAnomalyInput {
  networkId: string | null;
  currency?: string;
  hourBucket: string; // e.g. "2026-12-20T05"
  conversionCount: number;
  revenueAmount: number; // may be negative for refunds
  refundAmount?: number;
  spikeCountThreshold?: number;
  spikeRevenueThreshold?: number;
}

export interface HourlyConversionAnomalyResult {
  triggered: boolean;
  reasons: Array<"conversion_count_spike" | "revenue_spike">;
  networkId: string | null;
  currency: string;
  hourBucket: string;
  conversionCount: number;
  revenueAmount: number;
  refundAmount: number;
  countThreshold: number;
  revenueThreshold: number;
}

export interface NetworkAnomalyPauseEntry {
  pausedAt: string;
  until: string;
  reasons: string[];
  currency: string;
  conversionCount: number;
  revenueAmount: number;
  refundAmount: number;
}

export interface NetworkAnomalyPauseState {
  pausedNetworks: Record<string, NetworkAnomalyPauseEntry>;
}

export interface CapiCircuitBreakerState {
  pausedPlatforms: Partial<Record<CapiPlatform, { pausedAt: string; until: string; reason: string; failures: number }>>;
  failureStreaks?: Partial<Record<CapiPlatform, number>>;
}

export const DEFAULT_CAPI_CIRCUIT_STATE: CapiCircuitBreakerState = {
  pausedPlatforms: {},
  failureStreaks: {},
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
    currency: (input.currency ?? "USD").trim().toUpperCase() || "USD",
    hourBucket: input.hourBucket,
    conversionCount: input.conversionCount,
    revenueAmount: input.revenueAmount,
    refundAmount: input.refundAmount ?? 0,
    countThreshold,
    revenueThreshold,
  };
}

export async function readCapiCircuitBreakerState(db: D1Database): Promise<CapiCircuitBreakerState> {
  try {
    const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = ?", [
      CAPI_CIRCUIT_BREAKER_KEY,
    ]);
    if (!row?.value) return { pausedPlatforms: {}, failureStreaks: {} };
    const parsed = JSON.parse(row.value) as CapiCircuitBreakerState;
    return {
      pausedPlatforms:
        parsed?.pausedPlatforms && typeof parsed.pausedPlatforms === "object" ? parsed.pausedPlatforms : {},
      failureStreaks: parsed?.failureStreaks && typeof parsed.failureStreaks === "object" ? parsed.failureStreaks : {},
    };
  } catch {
    return { pausedPlatforms: {}, failureStreaks: {} };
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
  const streaks = state.failureStreaks ?? {};

  if (ok) {
    const hadState = Boolean(state.pausedPlatforms[platform] || streaks[platform]);
    if (hadState) {
      delete state.pausedPlatforms[platform];
      delete streaks[platform];
      state.failureStreaks = streaks;
      await writeCapiCircuitBreakerState(db, state);
    }
    return { paused: false, consecutiveFailures: 0, state };
  }

  const prevFailures = options.consecutiveFailures ?? streaks[platform] ?? 0;
  const nextFailures = prevFailures + 1;
  streaks[platform] = nextFailures;
  state.failureStreaks = streaks;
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

  await writeCapiCircuitBreakerState(db, state);
  return { paused: false, consecutiveFailures: nextFailures, state };
}

export async function readNetworkAnomalyPauseState(db: D1Database): Promise<NetworkAnomalyPauseState> {
  try {
    const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = ?", [
      NETWORK_ANOMALY_PAUSE_KEY,
    ]);
    if (!row?.value) return { pausedNetworks: {} };
    const parsed = JSON.parse(row.value) as NetworkAnomalyPauseState;
    return {
      pausedNetworks: parsed?.pausedNetworks && typeof parsed.pausedNetworks === "object" ? parsed.pausedNetworks : {},
    };
  } catch {
    return { pausedNetworks: {} };
  }
}

export function isNetworkAnomalyPaused(
  state: NetworkAnomalyPauseState,
  networkId: string,
  nowMs: number = Date.now(),
): boolean {
  const entry = state.pausedNetworks[networkId];
  if (!entry) return false;
  const untilMs = Date.parse(entry.until);
  return Number.isFinite(untilMs) && nowMs < untilMs;
}

/** Pauses downstream dispatch for networks that triggered hourly conversion anomalies (inbound recording remains open). */
export async function recordNetworkAnomalyPauses(
  db: D1Database,
  anomalies: HourlyConversionAnomalyResult[],
  nowMs: number = Date.now(),
  cooldownMs: number = DEFAULT_CAPI_PAUSE_COOLDOWN_MS,
): Promise<NetworkAnomalyPauseState> {
  const state = await readNetworkAnomalyPauseState(db);
  const pausedAt = new Date(nowMs).toISOString();
  const until = new Date(nowMs + cooldownMs).toISOString();
  let changed = false;

  for (const item of anomalies) {
    if (!item.triggered || !item.networkId) continue;
    state.pausedNetworks[item.networkId] = {
      pausedAt,
      until,
      reasons: item.reasons,
      currency: item.currency,
      conversionCount: item.conversionCount,
      revenueAmount: item.revenueAmount,
      refundAmount: item.refundAmount,
    };
    changed = true;
  }

  if (changed) {
    await executeSql(
      db,
      "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [NETWORK_ANOMALY_PAUSE_KEY, JSON.stringify(state)],
    );
  }
  return state;
}

/** Queries the previous complete UTC hour of conversions per (network, currency), separating positive revenue from refunds. */
export async function checkRecentHourlyConversionAnomalies(
  db: D1Database,
  nowMs: number,
  options: { spikeCountThreshold?: number; spikeRevenueThreshold?: number } = {},
): Promise<HourlyConversionAnomalyResult[]> {
  const hourEndMs = Math.floor(nowMs / 3_600_000) * 3_600_000;
  const hourStartMs = hourEndMs - 3_600_000;
  const startIso = new Date(hourStartMs).toISOString();
  const endIso = new Date(hourEndMs).toISOString();
  const hourBucket = startIso.slice(0, 13);

  const rows = await queryAll<{
    network_id: string | null;
    currency?: string | null;
    conv_count: number;
    positive_revenue?: number;
    refund_amount?: number;
    total_revenue?: number;
  }>(
    db,
    `SELECT o.network_id AS network_id,
            COALESCE(NULLIF(UPPER(TRIM(c.currency)), ''), 'USD') AS currency,
            COUNT(*) AS conv_count,
            COALESCE(SUM(CASE WHEN c.revenue > 0 THEN c.revenue ELSE 0 END), 0) AS positive_revenue,
            COALESCE(SUM(CASE WHEN c.revenue < 0 THEN -c.revenue ELSE 0 END), 0) AS refund_amount
     FROM conversions c
     LEFT JOIN offers o ON CAST(o.id AS TEXT) = c.offer_id
     WHERE c.created_at >= ? AND c.created_at < ?
     GROUP BY o.network_id, COALESCE(NULLIF(UPPER(TRIM(c.currency)), ''), 'USD')`,
    [startIso, endIso],
  );

  const triggered: HourlyConversionAnomalyResult[] = [];
  for (const row of rows) {
    const rev = row.positive_revenue !== undefined ? Number(row.positive_revenue) : Number(row.total_revenue ?? 0);
    const result = evaluateHourlyConversionAnomaly({
      networkId: row.network_id ?? null,
      currency: row.currency ?? "USD",
      hourBucket,
      conversionCount: Number(row.conv_count ?? 0),
      revenueAmount: rev,
      refundAmount: Number(row.refund_amount ?? 0),
      spikeCountThreshold: options.spikeCountThreshold,
      spikeRevenueThreshold: options.spikeRevenueThreshold,
    });
    if (result.triggered) triggered.push(result);
  }
  return triggered;
}
