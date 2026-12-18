/**
 * @module entities/workbench
 * @description Workbench-scoped entity membership, pagination, and filter query helpers.
 */
import { ENTITIES, type EntityQuery } from "./registry";
import { listWhere, type EntityListFilter } from "./queries";

/** Entity names supported by workbench analytics and metric-sorted list queries. */
export type WorkbenchEntityName = "sources" | "networks" | "campaigns" | "offers" | "landings";

/** Filter subset shared between workbench list endpoints and report queries. */
export type WorkbenchEntityFilter = Pick<
  EntityListFilter,
  "search" | "state" | "group" | "source" | "network" | "landing"
>;

/**
 * Builds a query returning matching entity IDs for a workbench filter up to `limit`.
 *
 * @param name - Workbench entity name.
 * @param filter - Workbench filter criteria.
 * @param limit - Maximum IDs to return.
 * @returns Parameterized SQL query.
 */
export function workbenchEntityIds(
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
  limit: number,
): EntityQuery {
  const def = ENTITIES[name];
  const where = listWhere(def, filter);
  return {
    sql: `SELECT CAST(id AS TEXT) AS id FROM ${def.table} WHERE ${where.sql} LIMIT ?`,
    params: [...where.params, limit],
  };
}

/**
 * Builds a query fetching full entity rows for a given set of workbench IDs.
 *
 * @param name - Workbench entity name.
 * @param filter - Workbench filter criteria.
 * @param ids - Target entity IDs.
 * @returns Parameterized SQL query.
 */
export function workbenchEntityRows(
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
  ids: string[],
): EntityQuery {
  const def = ENTITIES[name];
  const where = listWhere(def, filter);
  return {
    sql: `SELECT * FROM ${def.table} WHERE ${where.sql}
      AND id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))`,
    params: [...where.params, JSON.stringify(ids)],
  };
}

/**
 * Builds a paginated and sorted query within a bounded set of workbench entity IDs.
 *
 * @param name - Workbench entity name.
 * @param filter - Workbench filter criteria.
 * @param ids - Candidate entity IDs.
 * @param sort - Allow-listed sort column.
 * @param order - Sort direction (`asc` or `desc`).
 * @param limit - Page size limit.
 * @param offset - Row offset.
 * @returns Parameterized SQL query.
 */
export function workbenchEntityPage(
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
  ids: string[],
  sort: string,
  order: "asc" | "desc",
  limit: number,
  offset: number,
): EntityQuery {
  const def = ENTITIES[name];
  const where = listWhere(def, filter);
  const dir = order === "asc" ? "ASC" : "DESC";
  return {
    sql: `SELECT * FROM ${def.table} WHERE ${where.sql}
      AND id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
      ORDER BY ${sort} ${dir}, id DESC LIMIT ? OFFSET ?`,
    params: [...where.params, JSON.stringify(ids), limit, offset],
  };
}

/**
 * Builds a query resolving current and legacy entity IDs matching a workbench filter.
 *
 * @param name - Workbench entity name.
 * @param filter - Workbench filter criteria.
 * @param ids - Candidate current or legacy IDs.
 * @returns Parameterized SQL query returning `{ id, legacy_id }`.
 */
export function workbenchEntityMembership(
  name: WorkbenchEntityName,
  filter: WorkbenchEntityFilter,
  ids: string[],
): EntityQuery {
  const def = ENTITIES[name];
  const where = listWhere(def, filter);
  return {
    sql: `SELECT CAST(id AS TEXT) AS id, legacy_id FROM ${def.table} WHERE ${where.sql}
      AND id IN (
        WITH candidates AS (SELECT value FROM json_each(?))
        SELECT id FROM ${def.table} WHERE id IN (SELECT value FROM candidates)
        UNION
        SELECT id FROM ${def.table} WHERE legacy_id IN (SELECT value FROM candidates)
      )`,
    params: [...where.params, JSON.stringify(ids)],
  };
}

/**
 * Builds a bounded existence check (`SELECT 1 ... LIMIT 1`) for a workbench filter.
 *
 * @param name - Workbench entity name.
 * @param filter - Workbench filter criteria.
 * @returns Parameterized SQL query.
 */
export function workbenchEntityExists(name: WorkbenchEntityName, filter: WorkbenchEntityFilter): EntityQuery {
  const def = ENTITIES[name];
  const where = listWhere(def, filter);
  return { sql: `SELECT 1 FROM ${def.table} WHERE ${where.sql} LIMIT 1`, params: where.params };
}

/**
 * Extracts and normalizes a {@link WorkbenchEntityFilter} from a query parameter getter.
 *
 * @param query - Query parameter lookup function.
 * @returns Normalized workbench filter object.
 */
export function workbenchEntityFilter(query: (key: string) => string | undefined): WorkbenchEntityFilter {
  return {
    search: query("q")?.trim().slice(0, 100) || undefined,
    state: query("state")?.trim().slice(0, 50) || undefined,
    group: query("group")?.trim().slice(0, 200) || undefined,
    source: query("source")?.trim().slice(0, 128) || undefined,
    network: query("network")?.trim().slice(0, 128) || undefined,
    landing: query("landing")?.trim().slice(0, 128) || undefined,
  };
}
