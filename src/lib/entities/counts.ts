/**
 * @module entities/counts
 * @description Row serialization and batched relationship-count readers for entity list endpoints.
 */
import { D1_MAX_BIND_PARAMS, queryAll } from "../../infra/db";
import { flowCampaignIdsSql } from "../flow-visibility";
import type { EntityQuery } from "./registry";

/**
 * Serializes a single D1 entity row for API output (stringifies `id` and strips `postback_key_hash`).
 *
 * @param row - Raw database row.
 * @returns Serialized row safe for JSON responses.
 */
export function serializeEntityRow<T extends Record<string, unknown>>(row: T): T {
  const { postback_key_hash: _hash, ...rest } = row as Record<string, unknown>;
  return { ...rest, id: String(row.id) } as unknown as T;
}

/**
 * Serializes an array of D1 entity rows for API output.
 *
 * @param rows - Raw database rows.
 * @returns Array of serialized rows.
 */
export function serializeEntityRows<T extends Record<string, unknown>>(rows: T[]): T[] {
  return rows.map(serializeEntityRow);
}

/**
 * Reads distinct offer counts per landing ID in bounded D1 chunks.
 *
 * @param db - D1 database binding.
 * @param rows - Landing rows whose `id` values should be counted.
 * @returns Map of landing ID to distinct offer count.
 */
export async function readLandingOfferCounts(
  db: D1Database,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<string, number>> {
  const ids = Array.from(new Set(rows.map((row) => String(row.id ?? "")).filter(Boolean)));
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const CHUNK = D1_MAX_BIND_PARAMS;
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const chunk = ids.slice(offset, offset + CHUNK);
    const sql = `WITH l(id) AS (VALUES ${chunk.map(() => "(?)").join(",")})
      SELECT l.id AS id,
        (SELECT COUNT(DISTINCT f.offer_id) FROM flows f
          WHERE f.landing_id = l.id AND f.offer_id IS NOT NULL) AS offer_count
      FROM l`;
    const found = await queryAll<{ id: string; offer_count: number }>(db, sql, chunk);
    for (const row of found) out.set(String(row.id), Number(row.offer_count ?? 0));
  }
  return out;
}

/**
 * Reads non-archived campaign counts per domain ID in bounded D1 chunks.
 *
 * @param db - D1 database binding.
 * @param rows - Domain rows whose `id` values should be counted.
 * @returns Map of domain ID to active/inactive campaign count.
 */
export async function readDomainCampaignCounts(
  db: D1Database,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<string, number>> {
  const ids = Array.from(new Set(rows.map((row) => String(row.id ?? "").trim()).filter(Boolean)));
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const CHUNK = D1_MAX_BIND_PARAMS;
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const chunk = ids.slice(offset, offset + CHUNK);
    const sql = `SELECT domain_id, COUNT(*) AS n FROM campaigns
      WHERE archived_at IS NULL AND domain_id IS NOT NULL
        AND domain_id IN (${chunk.map(() => "?").join(",")})
      GROUP BY domain_id`;
    const found = await queryAll<{ domain_id: string; n: number }>(db, sql, chunk);
    for (const row of found) out.set(String(row.domain_id).trim(), Number(row.n));
  }
  return out;
}

/**
 * Builds an index-backed SQL query for counting visible flows per campaign ID.
 *
 * @param ids - Campaign IDs for the current page.
 * @returns Parameterized query, or `null` if `ids` is empty.
 */
export function campaignFlowCountsQuery(ids: ReadonlyArray<string>): EntityQuery | null {
  const chunk = Array.from(new Set(ids.map((id) => String(id ?? "").trim()).filter(Boolean)));
  if (chunk.length === 0) return null;
  return {
    sql: `WITH c(id) AS (VALUES ${chunk.map(() => "(?)").join(",")})
      SELECT c.id AS id,
        (SELECT COUNT(*) FROM campaign_flows cf
           JOIN flows f ON f.id = cf.flow_id
          WHERE cf.campaign_id = CAST(c.id AS TEXT)
            AND f.archived_at IS NULL)
        + (SELECT COUNT(*) FROM flows f
           WHERE f.campaign_id = CAST(c.id AS TEXT)
             AND f.archived_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM campaign_flows any_cf
                              WHERE any_cf.flow_id = CAST(f.id AS TEXT)))
        AS flow_count
      FROM c`,
    params: chunk,
  };
}

/**
 * Validates that a raw count value is a non-negative safe integer.
 *
 * @param raw - Raw column value returned from D1.
 * @returns Non-negative integer or `null` if invalid.
 */
export function nonNegativeCount(raw: unknown): number | null {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
}

/**
 * Reads visible flow counts per campaign ID in bounded D1 chunks.
 *
 * @param db - D1 database binding.
 * @param rows - Campaign rows whose `id` values should be counted.
 * @returns Map of campaign ID to visible flow count.
 */
export async function readCampaignFlowCounts(
  db: D1Database,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<string, number>> {
  const ids = Array.from(new Set(rows.map((row) => String(row.id ?? "").trim()).filter(Boolean)));
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const CHUNK = D1_MAX_BIND_PARAMS;
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const query = campaignFlowCountsQuery(ids.slice(offset, offset + CHUNK));
    if (!query) continue;
    const found = await queryAll<{ id: string; flow_count: number }>(db, query.sql, query.params);
    for (const row of found) {
      const n = nonNegativeCount(row.flow_count);
      if (n !== null) out.set(String(row.id).trim(), n);
    }
  }
  return out;
}

/**
 * Reads sorted non-archived campaign ID lists for each flow row.
 *
 * @param db - D1 database binding.
 * @param rows - Flow rows whose `id` values should be resolved.
 * @returns Map of flow ID to sorted campaign ID array.
 */
export async function readFlowCampaignLinks(
  db: D1Database,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Map<string, string[]>> {
  const ids = Array.from(new Set(rows.map((row) => String(row.id ?? "").trim()).filter(Boolean)));
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  const CHUNK = D1_MAX_BIND_PARAMS;
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const chunk = ids.slice(offset, offset + CHUNK);
    const sql = `SELECT id, ${flowCampaignIdsSql()} AS campaign_ids FROM flows
      WHERE id IN (${chunk.map(() => "?").join(",")})`;
    const found = await queryAll<{ id: unknown; campaign_ids: string }>(db, sql, chunk);
    for (const row of found) {
      out.set(String(row.id), JSON.parse(row.campaign_ids) as string[]);
    }
  }
  for (const list of out.values()) list.sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
  return out;
}
