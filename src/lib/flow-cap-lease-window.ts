/**
 * Deterministic flow-cap window bucket key helper (#1780 DO-RM-3 Slice 4b).
 *
 * Pure, zero-`zod`, zero-DO helper mapping `(campaignId, flowId, window, nowMs)`
 * to stable UTC bucket keys and expiry timestamps for D1 quota lease storage.
 *
 * @module lib/flow-cap-lease-window
 */

export type FlowCapLeaseWindow = "hourly" | "daily" | "rolling_24h" | "monthly" | "lifetime";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export interface FlowCapWindowBucket {
  bucketKey: string;
  windowLabel: FlowCapLeaseWindow;
  windowStartMs: number;
  windowEndMs: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatUtcDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/**
 * Resolves a deterministic UTC bucket key and `[windowStartMs, windowEndMs)` bounds
 * for a given flow cap window.
 */
export function resolveFlowCapWindowBucket(
  campaignId: string,
  flowId: string,
  windowLabel: FlowCapLeaseWindow,
  nowMs = Date.now(),
): FlowCapWindowBucket {
  const date = new Date(nowMs);

  if (windowLabel === "hourly") {
    const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours());
    const label = `${formatUtcDate(date)}T${pad2(date.getUTCHours())}`;
    return {
      bucketKey: `${campaignId}:${flowId}:hourly:${label}`,
      windowLabel,
      windowStartMs: start,
      windowEndMs: start + HOUR_MS,
    };
  }

  if (windowLabel === "daily" || windowLabel === "rolling_24h") {
    const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    return {
      bucketKey: `${campaignId}:${flowId}:${windowLabel}:${formatUtcDate(date)}`,
      windowLabel,
      windowStartMs: start,
      windowEndMs: start + DAY_MS,
    };
  }

  if (windowLabel === "monthly") {
    const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    const end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
    const label = `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}`;
    return {
      bucketKey: `${campaignId}:${flowId}:monthly:${label}`,
      windowLabel,
      windowStartMs: start,
      windowEndMs: end,
    };
  }

  return {
    bucketKey: `${campaignId}:${flowId}:lifetime:all`,
    windowLabel: "lifetime",
    windowStartMs: 0,
    windowEndMs: Number.MAX_SAFE_INTEGER,
  };
}
