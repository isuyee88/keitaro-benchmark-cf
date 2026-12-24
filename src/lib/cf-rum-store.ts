/**
 * cf-rum-store.ts —— `rum_vitals_hourly` D1 批量落库与非截断小时陈旧行清理（#1746 C1-5）。
 */
import type { D1Database } from "@cloudflare/workers-types";
import { executeBatch, prepareStmt, queryAll } from "../infra/db";

const UPSERT_BATCH_SIZE = 100;

export type RumMetricTuple = [number | null, number | null, number | null, number | null, number | null, number | null];

export interface NormalizedRumRow {
  hourUtc: string;
  requestHost: string;
  requestPath: string;
  campaignId: string;
  landingId: string;
  country: string;
  device: string;
  browser: string;
  samples: number;
  metrics: RumMetricTuple;
}

const UPSERT_SQL = `INSERT INTO rum_vitals_hourly (
  hour_utc, source_kind, request_host, request_path, campaign_id, landing_id,
  country, device, browser, samples,
  ttfb_p50_ms, ttfb_p75_ms, lcp_p75_ms, cls_p75, inp_p75_ms, fcp_p75_ms,
  updated_at
) VALUES (?, 'cf_rum', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(hour_utc, source_kind, request_host, request_path, country, device, browser)
DO UPDATE SET
  campaign_id = CASE WHEN excluded.campaign_id != '' THEN excluded.campaign_id ELSE rum_vitals_hourly.campaign_id END,
  landing_id = CASE WHEN excluded.landing_id != '' THEN excluded.landing_id ELSE rum_vitals_hourly.landing_id END,
  samples = excluded.samples,
  ttfb_p50_ms = excluded.ttfb_p50_ms,
  ttfb_p75_ms = excluded.ttfb_p75_ms,
  lcp_p75_ms = excluded.lcp_p75_ms,
  cls_p75 = excluded.cls_p75,
  inp_p75_ms = excluded.inp_p75_ms,
  fcp_p75_ms = excluded.fcp_p75_ms,
  updated_at = excluded.updated_at`;

const DELETE_STALE_SQL = `DELETE FROM rum_vitals_hourly
WHERE source_kind = 'cf_rum'
  AND hour_utc = ? AND request_host = ? AND request_path = ?
  AND country = ? AND device = ? AND browser = ?`;

export async function upsertRumVitalsRows(db: D1Database, rows: readonly NormalizedRumRow[]): Promise<number> {
  let upsertedRows = 0;
  for (let i = 0; i < rows.length; i += UPSERT_BATCH_SIZE) {
    const chunk = rows.slice(i, i + UPSERT_BATCH_SIZE);
    await executeBatch(
      db,
      chunk.map((r) =>
        prepareStmt(db, UPSERT_SQL, [
          r.hourUtc,
          r.requestHost,
          r.requestPath,
          r.campaignId,
          r.landingId,
          r.country,
          r.device,
          r.browser,
          r.samples,
          ...r.metrics,
        ]),
      ),
    );
    upsertedRows += chunk.length;
  }
  return upsertedRows;
}

/** 仅对未截断且本轮有返回的完整小时清理已消失的陈旧 cf_rum 行（绝不因截断误删历史数据）。 */
export async function pruneStaleRumRows(
  db: D1Database,
  cleanHours: readonly string[],
  activeKeys: ReadonlySet<string>,
): Promise<void> {
  if (cleanHours.length === 0) return;
  const placeholders = cleanHours.map(() => "?").join(", ");
  const existing = await queryAll<{
    hour_utc: string;
    request_host: string;
    request_path: string;
    country: string;
    device: string;
    browser: string;
  }>(
    db,
    `SELECT hour_utc, request_host, request_path, country, device, browser
     FROM rum_vitals_hourly
     WHERE source_kind = 'cf_rum' AND hour_utc IN (${placeholders})`,
    [...cleanHours],
  );
  const stale = existing.filter(
    (r) =>
      !activeKeys.has(JSON.stringify([r.hour_utc, r.request_host, r.request_path, r.country, r.device, r.browser])),
  );
  for (let i = 0; i < stale.length; i += UPSERT_BATCH_SIZE) {
    const chunk = stale.slice(i, i + UPSERT_BATCH_SIZE);
    await executeBatch(
      db,
      chunk.map((r) =>
        prepareStmt(db, DELETE_STALE_SQL, [r.hour_utc, r.request_host, r.request_path, r.country, r.device, r.browser]),
      ),
    );
  }
}
