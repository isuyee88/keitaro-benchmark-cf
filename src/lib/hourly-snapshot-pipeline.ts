/**
 * Shared hourly snapshot pipeline core for AE -> D1 rollup and ledger stores (#1746 C1-3).
 *
 * Consolidates whole-hour UTC validation, SQLite UTC timestamp/lease expressions, D1 batch
 * result/mutation helpers, cooperative AbortSignal/deadline guards, bounded chunked batch
 * execution, and the generic single-hour / multi-hour snapshot runner across:
 * - `src/lib/rollup.ts` (`click_stats_hourly`)
 * - `src/lib/zone-conv-rollup.ts` (`zone_conv_hourly`)
 * - `src/lib/flow-click-ledger-store.ts` (`flow_click_ledger_*`)
 * - `src/lib/progression-rollup-store.ts` (`progression_rollup_*`)
 *
 * @module lib/hourly-snapshot-pipeline
 */

import { executeBatch, type DbLike } from "../infra/db";

/** Canonical SQLite millisecond-precision UTC timestamp expression. */
export const SQLITE_NOW_UTC = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/** Canonical 30-second SQLite lease expiration expression. */
export const SQLITE_LEASE_EXPIRES_30S = "strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 seconds')";

/** Default maximum statements per chunked D1 batch write. */
export const DEFAULT_PIPELINE_CHUNK_SIZE = 100;

/** Validates a canonical whole-hour UTC ISO string (`YYYY-MM-DDTHH:00:00.000Z`). */
export function isWholeHourIso(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/.test(value) && !Number.isNaN(Date.parse(value));
}

/** Validates any canonical UTC ISO-8601 timestamp produced by `Date.prototype.toISOString()`. */
export function isCanonicalUtcIso(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

/** Returns `[from, to)` covering the 1-hour UTC window starting at `hourIso`. */
export function wholeHourRange(hourIso: string): { from: string; to: string } {
  return { from: hourIso, to: new Date(Date.parse(hourIso) + 3_600_000).toISOString() };
}

/** Extracts rows from a single `D1Result`, returning `null` if unsuccessful or malformed. */
export function d1ResultRows(result: D1Result | undefined): Record<string, unknown>[] | null {
  return result?.success === true && Array.isArray(result.results)
    ? (result.results as Record<string, unknown>[])
    : null;
}

/** Returns `true` when a D1 statement succeeded and modified exactly 1 row. */
export function d1StatementChanged(result: D1Result | undefined): boolean {
  return result?.success === true && result.meta?.changes === 1;
}

/** Throws the signal's abort reason (or a fallback Error) when cooperative cancellation fired. */
export function throwIfPipelineAborted(signal?: AbortSignal, label = "rollup"): void {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new Error(`${label} aborted`);
}

/** Returns `true` when an optional epoch-ms deadline has been reached. */
export function isPipelineDeadlineExceeded(deadlineAt?: number, nowMs = Date.now()): boolean {
  return deadlineAt !== undefined && nowMs >= deadlineAt;
}

/** Splits an array into bounded chunks of at most `chunkSize` items. */
export function chunkItems<T>(items: readonly T[], chunkSize = DEFAULT_PIPELINE_CHUNK_SIZE): T[][] {
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += safeSize) {
    chunks.push(items.slice(start, start + safeSize));
  }
  return chunks;
}

export interface ChunkedBatchOptions {
  chunkSize?: number;
  deadlineAt?: number;
  requireAllChanged?: boolean;
}

export type ChunkedBatchResult =
  { ok: true; written: number } | { ok: false; code: "deadline_exceeded" | "lease_lost" | "write_failed" };

/**
 * Executes bounded D1 `executeBatch` writes across item chunks with optional deadline
 * enforcement and per-statement single-row change verification.
 */
export async function executeChunkedD1Batch<T>(
  db: DbLike,
  items: readonly T[],
  buildStatement: (item: T) => D1PreparedStatement,
  options: ChunkedBatchOptions = {},
): Promise<ChunkedBatchResult> {
  if (items.length === 0) return { ok: true, written: 0 };
  const chunks = chunkItems(items, options.chunkSize ?? DEFAULT_PIPELINE_CHUNK_SIZE);
  let written = 0;
  for (const chunk of chunks) {
    if (isPipelineDeadlineExceeded(options.deadlineAt)) return { ok: false, code: "deadline_exceeded" };
    try {
      const results = await executeBatch(db, chunk.map(buildStatement));
      if (options.requireAllChanged && (results.length !== chunk.length || !results.every(d1StatementChanged))) {
        return { ok: false, code: "lease_lost" };
      }
      written += chunk.length;
    } catch {
      return { ok: false, code: "write_failed" };
    }
  }
  return { ok: true, written };
}

export interface HourlySnapshotResult {
  hour: string;
  rows: number;
  ok: boolean;
  error?: string;
}

export interface HourlySnapshotPipelineSpec<TState> {
  name: string;
  /** Loads source rows + existing snapshot state for the hour window `[from, to)`. */
  loadHour(hourIso: string, range: { from: string; to: string }, signal?: AbortSignal): Promise<TState>;
  /** Builds the atomic D1 publication statements and reports the published row count. */
  buildPublication(
    hourIso: string,
    state: TState,
    nowIso: string,
  ): { statements: D1PreparedStatement[]; rowCount: number };
  /** Optional best-effort failure receipt hook (must not mask the primary error). */
  onFailure?(result: HourlySnapshotResult): Promise<void>;
}

/** Runs one whole-hour AE -> D1 snapshot atomically inside a single D1 batch transaction. */
export async function runHourlySnapshotPipeline<TState>(
  db: DbLike,
  spec: HourlySnapshotPipelineSpec<TState>,
  hourIso: string,
  opts: { signal?: AbortSignal } = {},
): Promise<HourlySnapshotResult> {
  throwIfPipelineAborted(opts.signal, spec.name);
  if (!isWholeHourIso(hourIso)) throw new Error(`${spec.name} hour must be整点 ISO, got ${hourIso}`);
  const range = wholeHourRange(hourIso);
  const nowIso = new Date().toISOString();
  try {
    const state = await spec.loadHour(hourIso, range, opts.signal);
    throwIfPipelineAborted(opts.signal, spec.name);
    const { statements, rowCount } = spec.buildPublication(hourIso, state, nowIso);
    if (statements.length > 0) await executeBatch(db, statements);
    return { hour: hourIso, rows: rowCount, ok: true };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const failed: HourlySnapshotResult = { hour: hourIso, rows: 0, ok: false, error: message.slice(0, 500) };
    if (spec.onFailure) await spec.onFailure(failed);
    throw error;
  }
}

/** Runs an ordered list of whole hours sequentially, isolating single-hour failures unless aborted. */
export async function runHourlySnapshotBatch<TState>(
  db: DbLike,
  spec: HourlySnapshotPipelineSpec<TState>,
  hours: readonly string[],
  opts: { signal?: AbortSignal } = {},
): Promise<HourlySnapshotResult[]> {
  const out: HourlySnapshotResult[] = [];
  for (const hour of hours) {
    throwIfPipelineAborted(opts.signal, spec.name);
    try {
      out.push(await runHourlySnapshotPipeline(db, spec, hour, opts));
    } catch (error: unknown) {
      if (opts.signal?.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      out.push({ hour, rows: 0, ok: false, error: message.slice(0, 500) });
    }
  }
  return out;
}
