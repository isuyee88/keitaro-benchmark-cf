/**
 * Isolate-local flow cap exhaustion memoization and atomic Durable Object cap reservation/release.
 *
 * @module routes/click/flow-cap
 */

import { zeroDoHotPathEnabled } from "../../lib/sticky-binding-cookie";
import { createFlowCapLeaseD1Store } from "../../infra/db/flow-cap-lease-store";
import type { FlowConfig } from "../../lib/flow-config";
import { parseFlowFilters } from "../../../shared/flow-filters";
import { flowCapExhaustedMemoMs, flowCapFailClosed } from "../../lib/env-tuning";
import { createFlowCapLeaseGuard } from "../../lib/flow-cap-lease-guard";
import { resolveFlowCapWindowBucket, type FlowCapLeaseWindow } from "../../lib/flow-cap-lease-window";
import { emitFlowCapUnavailablePoint } from "../../lib/flow-cap-telemetry";
import type { ClickRuntimeState, UniqueStub } from "./types";

const FLOW_CAP_EXHAUSTED_MEMO_MAX = 512;
const D1_LEASE_RECEIPT_PREFIX = "d1lease:";
const flowCapExhaustedMemo = new Map<string, number>();
const flowCapLeaseGuard = createFlowCapLeaseGuard();

/**
 * Clears isolate-local cap exhaustion memo entries for a specific `(campaignId, flowId)` pair.
 *
 * @param campaignId Campaign ID owning the flow.
 * @param flowId Flow ID whose cap memo should be invalidated.
 */
export function clearFlowCapExhaustedFor(campaignId: string, flowId: string): void {
  const prefix = `${campaignId}:${flowId}:`;
  for (const k of flowCapExhaustedMemo.keys()) {
    if (k.startsWith(prefix)) flowCapExhaustedMemo.delete(k);
  }
  flowCapLeaseGuard.clearBucket(prefix);
}

/**
 * Clears all isolate-local flow cap exhaustion memos (intended for test isolation).
 */
export function resetFlowCapExhaustedMemo(): void {
  flowCapExhaustedMemo.clear();
  flowCapLeaseGuard.clearAll();
}

type FlowCapWindow = Parameters<NonNullable<UniqueStub["reserveFlowClick"]>>[0]["caps"][number]["window"];

function extractPositiveFlowCaps(flow: FlowConfig): Array<{ window: FlowCapWindow; limit: number }> {
  const parsed = parseFlowFilters(flow.filters);
  if (!parsed.ok || parsed.config.mode === "OR") return [];
  return parsed.config.rows
    .filter((row) => row.type === "limit_clicks" && row.mode !== "IS_NOT" && row.values.length > 0)
    .map((row) => ({ window: (row.window ?? "rolling_24h") as FlowCapWindow, limit: Number(row.values[0]) }))
    .filter((cap) => Number.isSafeInteger(cap.limit) && cap.limit >= 1);
}

function isCapMemoExhausted(capMemoKey: string, capMemoTtl: number): boolean {
  if (capMemoTtl <= 0) return false;
  const exhaustedAt = flowCapExhaustedMemo.get(capMemoKey);
  return exhaustedAt !== undefined && Date.now() - exhaustedAt <= capMemoTtl;
}

function recordCapMemoExhausted(capMemoKey: string, capMemoTtl: number): void {
  if (capMemoTtl <= 0) return;
  if (flowCapExhaustedMemo.size >= FLOW_CAP_EXHAUSTED_MEMO_MAX) {
    const oldest = flowCapExhaustedMemo.keys().next().value;
    if (oldest !== undefined) flowCapExhaustedMemo.delete(oldest);
  }
  flowCapExhaustedMemo.set(capMemoKey, Date.now());
}

/**
 * Atomically reserves a slot in the flow's `UniqueShard` when `limit_clicks` rules are active.
 *
 * @param state Per-request runtime state.
 * @param campaignId Campaign ID owning the flow.
 * @param flow Candidate flow configuration.
 * @param usedDegradedCounts Whether AE click counts fell back to degraded zero counts.
 * @returns Whether the cap is reached and the reservation receipt ID if admitted.
 */
function isD1LeaseBackend(env: ClickRuntimeState["env"]): boolean {
  return zeroDoHotPathEnabled(env) || env.FLOW_CAP_BACKEND?.trim().toLowerCase() === "d1_lease";
}

function mapFlowCapWindowToLeaseWindow(window: FlowCapWindow): FlowCapLeaseWindow {
  if (window === "per_hour") return "hourly";
  if (window === "all_time") return "lifetime";
  return "rolling_24h";
}

async function reserveFlowCapViaD1Lease(
  state: ClickRuntimeState,
  campaignId: string,
  flowId: string,
  caps: Array<{ window: FlowCapWindow; limit: number }>,
  failClosed: boolean,
): Promise<{ reached: boolean; reservationId: string | null }> {
  const db = state.env.DB;
  if (!db) return { reached: failClosed, reservationId: null };
  const store = createFlowCapLeaseD1Store(db);
  const nowMs = Date.now();
  const admittedBuckets: string[] = [];
  const rollbackAdmitted = () => {
    for (const key of admittedBuckets) flowCapLeaseGuard.releaseClick(key, nowMs);
  };
  try {
    for (const cap of caps) {
      const leaseWindow = mapFlowCapWindowToLeaseWindow(cap.window);
      const bucket = resolveFlowCapWindowBucket(campaignId, flowId, leaseWindow, nowMs);
      const res = await flowCapLeaseGuard.tryAdmitClick(store, {
        bucketKey: bucket.bucketKey,
        capLimit: cap.limit,
        windowEndMs: bucket.windowEndMs,
        nowMs,
      });
      if (!res.admitted) {
        rollbackAdmitted();
        return { reached: res.source === "conflict" ? failClosed : true, reservationId: null };
      }
      admittedBuckets.push(bucket.bucketKey);
    }
    return { reached: false, reservationId: `${D1_LEASE_RECEIPT_PREFIX}${admittedBuckets.join("|")}` };
  } catch (error) {
    rollbackAdmitted();
    console.warn({ event: "flow_cap_d1_lease_unavailable", flowId, failClosed, error: String(error) });
    emitFlowCapUnavailablePoint(state.env.CACHE_AE, {
      campaignId,
      flowId,
      reason: "reserve_unavailable",
      at: Date.now(),
    });
    return { reached: failClosed, reservationId: null };
  }
}

export async function reserveFlowCap(
  state: ClickRuntimeState,
  campaignId: string,
  flow: FlowConfig,
  usedDegradedCounts = false,
): Promise<{ reached: boolean; reservationId: string | null }> {
  const { env, options, hasExecutionCtx } = state;
  if (options.dryRun) return { reached: false, reservationId: null };
  const caps = extractPositiveFlowCaps(flow);
  if (!caps.length) return { reached: false, reservationId: null };

  const failClosed = usedDegradedCounts || flowCapFailClosed(env);
  if (isD1LeaseBackend(env)) {
    return reserveFlowCapViaD1Lease(state, campaignId, flow.flowId, caps, failClosed);
  }

  const capShardName = `cap:${campaignId}:${flow.flowId}`;
  const stub = env.UNIQUE_DO
    ? (env.UNIQUE_DO.get(env.UNIQUE_DO.idFromName(capShardName), { locationHint: "wnam" }) as unknown as UniqueStub)
    : null;
  if (!stub || typeof stub.reserveFlowClick !== "function") {
    return { reached: failClosed, reservationId: null };
  }

  const capMemoTtl = hasExecutionCtx ? flowCapExhaustedMemoMs(env) : 0;
  const capMemoKey = `${campaignId}:${flow.flowId}:${caps.map((cap) => `${cap.window}=${cap.limit}`).join(",")}`;
  if (isCapMemoExhausted(capMemoKey, capMemoTtl)) {
    return { reached: true, reservationId: null };
  }
  try {
    const reservation = await stub.reserveFlowClick({ flowId: flow.flowId, caps });
    if (!reservation.admitted) recordCapMemoExhausted(capMemoKey, capMemoTtl);
    return {
      reached: !reservation.admitted,
      reservationId: reservation.admitted ? (reservation.reservationId ?? null) : null,
    };
  } catch (error) {
    console.warn({ event: "flow_cap_unavailable", flowId: flow.flowId, failClosed, error: String(error) });
    emitFlowCapUnavailablePoint(env.CACHE_AE, {
      campaignId,
      flowId: flow.flowId,
      reason: "reserve_unavailable",
      at: Date.now(),
    });
    return { reached: failClosed, reservationId: null };
  }
}

/**
 * Symmetrically refunds a previously reserved flow cap slot on transfer or downstream failure.
 *
 * @param state Per-request runtime state.
 * @param campaignId Campaign ID owning the flow.
 * @param flowId Flow ID whose reservation should be released.
 * @param reservationId Reservation receipt ID returned by {@link reserveFlowCap}.
 */
export async function releaseFlowCap(
  state: ClickRuntimeState,
  campaignId: string,
  flowId: string,
  reservationId: string | null,
): Promise<void> {
  const { env, options } = state;
  if (options.dryRun || !reservationId || !flowId) return;
  if (reservationId.startsWith(D1_LEASE_RECEIPT_PREFIX)) {
    const keys = reservationId.slice(D1_LEASE_RECEIPT_PREFIX.length).split("|").filter(Boolean);
    const nowMs = Date.now();
    for (const key of keys) flowCapLeaseGuard.releaseClick(key, nowMs);
    return;
  }
  clearFlowCapExhaustedFor(campaignId, flowId);
  const capShardName = `cap:${campaignId}:${flowId}`;
  const stub = env.UNIQUE_DO
    ? (env.UNIQUE_DO.get(env.UNIQUE_DO.idFromName(capShardName), { locationHint: "wnam" }) as unknown as UniqueStub)
    : null;
  if (!stub || typeof stub.releaseFlowClick !== "function") return;
  try {
    await stub.releaseFlowClick({ flowId, reservationId });
  } catch (error) {
    console.warn({ event: "flow_cap_release_unavailable", flowId, error: String(error) });
    emitFlowCapUnavailablePoint(env.CACHE_AE, {
      campaignId,
      flowId,
      reason: "release_unavailable",
      at: Date.now(),
    });
  }
}
