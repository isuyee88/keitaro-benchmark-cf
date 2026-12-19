/**
 * @module web/lib/report/queries
 * API client functions for dimension, time-series, network,
 * landing progression, and saved-preset report endpoints.
 */

import { isFreshReadWindow } from "../admin-fresh-read";
import { apiFetch } from "../api";
import type { Bucket, Dim } from "./dimensions";
import {
  buildQs,
  decodeLandingProgression,
  normalizeDimensionReportRows,
  normalizeReportRow,
  normalizeTimeSeriesReportPage,
} from "./normalize";
import type {
  EntityReportFilter,
  LandingProgressionRow,
  RawReportPayload,
  ReportQueryOptions,
  ReportRow,
  SavedReportPreset,
  SaveReportPresetInput,
  TimeSeriesPoint,
  TimeSeriesReportPage,
} from "./types";

/**
 * Queries `/api/report/over` for a single dimension and normalizes rows into {@link ReportRow} items.
 *
 * @param dim - Target dimension key.
 * @param sinceIso - Inclusive lower bound ISO-8601 timestamp.
 * @param opts - Optional query filters, scope, and abort signal.
 * @returns Array of normalized {@link ReportRow} records.
 */
export async function fetchDimensionReport(
  dim: Dim,
  sinceIso: string,
  opts: ReportQueryOptions = {},
): Promise<ReportRow[]> {
  const qs = buildQs({
    dim,
    since_iso: sinceIso,
    campaign_id: opts.campaignId,
    metrics: opts.metrics ? "1" : undefined,
    until_iso: opts.untilIso,
    entity_scope: opts.entityScope,
    fresh: Boolean(opts.entityScope) && isFreshReadWindow() ? "1" : undefined,
    q: opts.entityFilter?.search?.trim() || undefined,
    state: opts.entityFilter?.state,
    group: opts.entityFilter?.group,
    source: opts.entityFilter?.source,
    network: opts.entityFilter?.network,
  });
  const data = await apiFetch<RawReportPayload>(
    `/api/report/over?${qs}`,
    opts.signal ? { signal: opts.signal } : undefined,
  );
  return normalizeDimensionReportRows(data, dim);
}

/**
 * Queries `/api/report/over?bucket=...` and returns normalized {@link TimeSeriesPoint} rows.
 *
 * @param bucket - Time bucket granularity.
 * @param sinceIso - Inclusive lower bound ISO-8601 timestamp.
 * @param opts - Optional query filters and abort signal.
 * @returns Sorted array of {@link TimeSeriesPoint} records.
 */
export async function fetchTimeSeriesReport(
  bucket: Bucket,
  sinceIso: string,
  opts: ReportQueryOptions = {},
): Promise<TimeSeriesPoint[]> {
  return (await fetchTimeSeriesReportPage(bucket, sinceIso, opts)).rows;
}

/**
 * Queries `/api/report/over?bucket=...` while preserving response-level capability
 * and coverage metadata even when zero buckets are returned.
 *
 * @param bucket - Time bucket granularity.
 * @param sinceIso - Inclusive lower bound ISO-8601 timestamp.
 * @param opts - Optional query filters and abort signal.
 * @returns Normalized {@link TimeSeriesReportPage}.
 */
export async function fetchTimeSeriesReportPage(
  bucket: Bucket,
  sinceIso: string,
  opts: ReportQueryOptions = {},
): Promise<TimeSeriesReportPage> {
  const qs = new URLSearchParams(
    buildQs({
      bucket,
      since_iso: sinceIso,
      campaign_id: opts.campaignId,
      metrics: opts.metrics ? "1" : undefined,
      until_iso: opts.untilIso,
      time_basis: opts.timeBasis,
    }),
  );
  for (const [dim, value] of Object.entries(opts.filters ?? {})) {
    if (value) qs.set(`filter_${dim}`, value);
  }
  const data = await apiFetch<RawReportPayload>(
    `/api/report/over?${qs}`,
    opts.signal ? { signal: opts.signal } : undefined,
  );
  return normalizeTimeSeriesReportPage(data, opts);
}

/**
 * Fetches network-level report rows from `/api/report/networks`
 * (using current D1 offer membership, including archived offers).
 *
 * @param sinceIso - Inclusive lower bound ISO-8601 timestamp.
 * @param untilIso - Optional exclusive upper bound ISO-8601 timestamp.
 * @param entityFilter - Optional entity filter for scoped network lists.
 * @returns Array of normalized {@link ReportRow} records.
 */
export async function fetchNetworkReport(
  sinceIso: string,
  untilIso?: string,
  entityFilter?: EntityReportFilter,
): Promise<ReportRow[]> {
  const qs = buildQs({
    since_iso: sinceIso,
    until_iso: untilIso,
    entity_scope: entityFilter ? "networks" : undefined,
    fresh: entityFilter && isFreshReadWindow() ? "1" : undefined,
    q: entityFilter?.search?.trim() || undefined,
    state: entityFilter?.state,
    group: entityFilter?.group,
    source: entityFilter?.source,
    network: entityFilter?.network,
  });
  const data = await apiFetch<RawReportPayload>("/api/report/networks?" + qs);
  return (data.rows ?? []).map((r) => normalizeReportRow(r, "networkId"));
}

/**
 * Fetches `/api/report/progression/landings` and indexes rows by `landingId`.
 *
 * @param sinceIso - Inclusive lower bound ISO-8601 timestamp.
 * @param untilIso - Optional exclusive upper bound ISO-8601 timestamp.
 * @param signal - Optional abort signal.
 * @returns Map from `landingId` to {@link LandingProgressionRow}.
 */
export async function fetchLandingProgression(
  sinceIso: string,
  untilIso?: string,
  signal?: AbortSignal,
): Promise<Map<string, LandingProgressionRow>> {
  const qs = buildQs({ since_iso: sinceIso, until_iso: untilIso });
  const data = await apiFetch<unknown>(`/api/report/progression/landings?${qs}`, {
    cache: "no-store",
    ...(signal ? { signal } : {}),
  });
  const decoded = decodeLandingProgression(data);
  return new Map(decoded.rows.map((row) => [row.landingId, row]));
}

/**
 * Lists all saved report presets from `/api/report/saved`.
 *
 * @returns Array of {@link SavedReportPreset} items.
 */
export async function fetchSavedReports(): Promise<SavedReportPreset[]> {
  const data = await apiFetch<{ ok: boolean; reports?: SavedReportPreset[] }>("/api/report/saved", {
    cache: "no-store",
  });
  return Array.isArray(data.reports) ? data.reports : [];
}

/**
 * Persists a new or updated report preset via `POST /api/report/saved`.
 *
 * @param input - Preset configuration payload.
 * @returns Updated list of {@link SavedReportPreset} items.
 */
export async function saveReportPreset(input: SaveReportPresetInput): Promise<SavedReportPreset[]> {
  const data = await apiFetch<{ ok: boolean; reports?: SavedReportPreset[] }>("/api/report/saved", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  return Array.isArray(data.reports) ? data.reports : [];
}

/**
 * Deletes a saved report preset by ID via `DELETE /api/report/saved/:id`.
 *
 * @param id - Preset ID to delete.
 * @returns Updated list of {@link SavedReportPreset} items.
 */
export async function deleteReportPreset(id: string): Promise<SavedReportPreset[]> {
  const data = await apiFetch<{ ok: boolean; reports?: SavedReportPreset[] }>(
    `/api/report/saved/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
  return Array.isArray(data.reports) ? data.reports : [];
}
