/**
 * @module report-object/workbench-scope
 * Workbench time-window validation, bounded entity ID/membership queries,
 * edge KV caching for click inputs, and error mapping.
 */

import { executeBatch, prepareStmt, queryAll } from "../../infra/db";
import type { Env } from "../../types";
import { CACHE_TTL } from "../cache";
import { edgeCache } from "../edge-cache";
import {
  workbenchEntityExists,
  workbenchEntityIds,
  workbenchEntityMembership,
  type WorkbenchEntityFilter,
  type WorkbenchEntityName,
} from "../entities";
import { reportCacheKey } from "../report-cache-key";
import { isValidSince, sinceFromQuery } from "../time";
import {
  GROUP_LIMIT_MESSAGE,
  ReportGroupLimitError,
  WORKBENCH_LIMIT,
  WorkbenchEntityLimitError,
  type WorkbenchWindow,
} from "./types";

const CLICK_CACHE_LIFETIME_MS = 30_000;
const CLICK_CACHE_KV_TTL_SECONDS = CACHE_TTL.statsKv;
const WORKBENCH_MEMBER_CHUNK = 99;
const WORKBENCH_MEMBER_BATCH = 20;

/**
 * Maps internal workbench/report limit errors to user-facing error messages.
 *
 * @param error - Caught error value.
 * @returns Human-readable error message.
 */
export function workbenchReadError(error: unknown): string {
  if (error instanceof WorkbenchEntityLimitError) return "more than 20000 matching entities; narrow the filters";
  if (error instanceof ReportGroupLimitError) return GROUP_LIMIT_MESSAGE;
  return "workbench metrics unavailable; retry";
}

function validWorkbenchTimestamp(value: string): boolean {
  const timestamp = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
  if (!timestamp.test(value) || !isValidSince(value)) return false;
  const date = value.slice(0, 10);
  return new Date(date).toISOString().slice(0, 10) === date;
}

/**
 * Validates and normalizes optional `since` and `until` query timestamps into a {@link WorkbenchWindow}.
 * Returns `undefined` if either timestamp is malformed or `until <= since`.
 *
 * @param rawSince - Optional raw `since` timestamp string.
 * @param rawUntil - Optional raw `until` timestamp string.
 * @returns Normalized {@link WorkbenchWindow} or `undefined` when invalid.
 */
export function workbenchWindow(rawSince?: string, rawUntil?: string): WorkbenchWindow | undefined {
  if ([rawSince, rawUntil].some((value) => value !== undefined && !validWorkbenchTimestamp(value))) return undefined;
  const since = new Date(sinceFromQuery(rawSince)).toISOString();
  const until = rawUntil === undefined ? undefined : new Date(rawUntil).toISOString();
  if (until && Date.parse(until) <= Date.parse(since)) return undefined;
  return { since, until };
}

/**
 * Reads matching entity IDs for a workbench filter, capped at {@link WORKBENCH_LIMIT}.
 * Throws {@link WorkbenchEntityLimitError} if more than {@link WORKBENCH_LIMIT} entities match.
 *
 * @param db - D1 database instance.
 * @param name - Workbench entity collection name.
 * @param filter - Entity filter criteria.
 * @returns Array of matching entity IDs.
 */
export async function readWorkbenchIds(
  db: D1Database,
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
): Promise<string[]> {
  const statement = workbenchEntityIds(name, filter, WORKBENCH_LIMIT + 1);
  const results = await queryAll<{ id: string }>(db, statement.sql, statement.params);
  if (results.length > WORKBENCH_LIMIT) throw new WorkbenchEntityLimitError();
  return results.map(({ id }) => id);
}

/**
 * Caches only the Analytics Engine click input in edge KV; D1 membership,
 * conversion types, and cost overlays are read fresh per request.
 *
 * @param env - Worker environment bindings.
 * @param name - Workbench entity collection name.
 * @param window - Normalized time window.
 * @param campaignId - Optional campaign ID filter.
 * @param fresh - When `true`, bypasses cache read.
 * @param load - Async loader invoked on cache miss.
 * @returns Cached or freshly loaded click rows.
 */
export async function cachedWorkbenchClicks<T>(
  env: Env,
  name: WorkbenchEntityName,
  window: WorkbenchWindow,
  campaignId: string | undefined,
  fresh: boolean,
  load: () => Promise<T[]>,
): Promise<T[]> {
  const kv = edgeCache();
  if (fresh || !kv) return load();
  const key = await reportCacheKey("workbench-clicks", env.ENVIRONMENT, [name, window.since, window.until, campaignId]);
  try {
    const hit = await kv.get<{ validUntil: number; rows: T[] }>(key, "json");
    if (hit && hit.validUntil > Date.now() && Array.isArray(hit.rows)) return hit.rows;
  } catch {
    // A cache failure should fall back to the report query.
  }
  const rows = await load();
  try {
    await kv.put(key, JSON.stringify({ validUntil: Date.now() + CLICK_CACHE_LIFETIME_MS, rows }), {
      expirationTtl: CLICK_CACHE_KV_TTL_SECONDS,
    });
  } catch {
    // Results are still usable if the cache cannot be populated.
  }
  return rows;
}

/**
 * Checks whether at least one entity matches the given workbench filter (`SELECT 1 ... LIMIT 1`).
 *
 * @param db - D1 database instance.
 * @param name - Workbench entity collection name.
 * @param filter - Entity filter criteria.
 * @returns `true` if at least one matching entity exists.
 */
export async function workbenchHasMembers(
  db: D1Database,
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
): Promise<boolean> {
  const statement = workbenchEntityExists(name, filter);
  const results = await queryAll<Record<string, unknown>>(db, statement.sql, statement.params);
  return results.length > 0;
}

/**
 * Verifies candidate entity IDs in bounded D1 `db.batch` chunks (`<= 99` candidates per statement,
 * `<= 20` statements per batch) and maps both canonical `id` and `legacy_id` to canonical `id`.
 *
 * @param db - D1 database instance.
 * @param name - Workbench entity collection name.
 * @param filter - Entity filter criteria.
 * @param ids - Candidate entity IDs to verify.
 * @returns Map from candidate/legacy ID to canonical entity ID.
 */
export async function readWorkbenchMembers(
  db: D1Database,
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
  ids: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const statements: { sql: string; params: unknown[] }[] = [];
  for (let offset = 0; offset < ids.length; offset += WORKBENCH_MEMBER_CHUNK) {
    statements.push(workbenchEntityMembership(name, filter, ids.slice(offset, offset + WORKBENCH_MEMBER_CHUNK)));
  }
  for (let index = 0; index < statements.length; index += WORKBENCH_MEMBER_BATCH) {
    const group = statements.slice(index, index + WORKBENCH_MEMBER_BATCH);
    const results = await executeBatch(
      db,
      group.map((statement) => prepareStmt(db, statement.sql, statement.params)),
    );
    for (const result of results ?? []) {
      const rows = (result as { results?: Array<{ id: string; legacy_id: string | null }> }).results ?? [];
      for (const { id, legacy_id } of rows) {
        out.set(id, id);
        if (legacy_id) out.set(legacy_id, id);
      }
    }
  }
  return out;
}
