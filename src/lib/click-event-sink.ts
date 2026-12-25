/**
 * @module click-event-sink
 * @description Async click fact persistence seam (`ClickFactEventV1` + `ClickEventSink`).
 *
 * Decouples click telemetry persistence on the `/c` hot path from the underlying transport:
 * - **Approach A (default active)**: `DirectAeClickSink` writes 100% identical 40-column
 *   Analytics Engine data points via `writeClickDataPoint(env.CLICK_AE, event.row)` with zero
 *   extra overhead or schema drift.
 * - **Approach B (Stage 5 drop-in)**: A future `QueueClickSink` backed by `CLICK_INGEST_QUEUE`
 *   can implement the same `ClickEventSink` interface to offload enrichment & persistence to an
 *   out-of-band consumer worker without touching `/c` routing logic.
 *
 * Zero `zod`, zero heavy deps (safe for Worker A slim data-plane bundle).
 */
import type { Env } from "../types";
import { writeClickDataPoint, type ClickAnalyticsRow } from "./ae";

/** Versioned minimal click fact envelope emitted by the `/c` hot path. */
export interface ClickFactEventV1 {
  v: 1;
  emittedAt: number;
  campaignId: string;
  clickId: string;
  /** Full Analytics Engine click row (preserves 100% 40-column AE parity). */
  row: ClickAnalyticsRow;
}

/** Sink contract for click fact emission. Implementations must never throw synchronously. */
export interface ClickEventSink {
  readonly mode: "direct_ae" | "queue";
  emit(event: ClickFactEventV1): void;
}

/** Builds a versioned {@link ClickFactEventV1} envelope from a resolved click row. */
export function createClickFactEventV1(row: ClickAnalyticsRow, emittedAt: number = Date.now()): ClickFactEventV1 {
  return {
    v: 1,
    emittedAt,
    campaignId: row.campaignId,
    clickId: row.clickId,
    row,
  };
}

/**
 * Approach A (default): Direct Analytics Engine sink writing bit-for-bit identical
 * 40-column AE data points. Safe no-op when `CLICK_AE` is unbound.
 */
export class DirectAeClickSink implements ClickEventSink {
  readonly mode = "direct_ae" as const;

  constructor(private readonly ae: Env["CLICK_AE"] | undefined) {}

  emit(event: ClickFactEventV1): void {
    if (!this.ae) return;
    writeClickDataPoint(this.ae, event.row);
  }
}

/**
 * Factory resolving the active click persistence sink for the current Worker environment.
 * Always returns {@link DirectAeClickSink} until a Stage 5 Queue sink binding is explicitly enabled.
 */
export function createClickEventSink(env: Partial<Pick<Env, "CLICK_AE">>): ClickEventSink {
  return new DirectAeClickSink(env.CLICK_AE);
}
