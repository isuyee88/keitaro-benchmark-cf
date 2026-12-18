/**
 * @module entities/queries
 * @description Parameterized CRUD, pagination, filtering, and archive SQL query builders for entities.
 */
import { flowCampaignIdsSql, flowRowColumns, flowVisibleForCampaignSql, linkedFlowColumns } from "../flow-visibility";
import type { EntityDef, EntityQuery } from "./registry";

/**
 * Builds an `INSERT INTO` query for an entity row.
 *
 * @param def - Entity definition.
 * @param id - Optional explicit row ID (omit for auto-increment).
 * @param row - Validated field values.
 * @returns Parameterized SQL query.
 */
export function insertEntity(def: EntityDef, id: string | undefined, row: Record<string, unknown>): EntityQuery {
  const cols = id === undefined ? def.fields : ["id", ...def.fields];
  const sql = `INSERT INTO ${def.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`;
  return { sql, params: [...(id === undefined ? [] : [id]), ...def.fields.map((f) => row[f] ?? null)] };
}

/**
 * Builds an `UPDATE` query for an unarchived entity row, clearing domain observations on hostname change.
 *
 * @param def - Entity definition.
 * @param id - Target entity ID.
 * @param row - Validated field values.
 * @returns Parameterized SQL query.
 */
export function updateEntity(def: EntityDef, id: string, row: Record<string, unknown>): EntityQuery {
  const observations =
    def.table === "domains"
      ? [
          "check_status",
          "last_checked_at",
          "error_note",
          "registrar",
          "dns_provider",
          "dns_nameservers",
          "ssl_redirect",
          "is_ssl",
          "cloudflare_proxy",
          "error_status",
          "error_solution",
          "next_check_at",
        ]
      : [];
  const sets = [
    ...def.fields.map((f) => `${f} = ?`),
    ...observations.map((f) => `${f} = CASE WHEN hostname IS ? THEN ${f} ELSE NULL END`),
  ].join(", ");
  const sql = `UPDATE ${def.table} SET ${sets}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND archived_at IS NULL`;
  return {
    sql,
    params: [...def.fields.map((f) => row[f] ?? null), ...observations.map(() => row.hostname ?? null), id],
  };
}

/**
 * Builds a basic unarchived entity list query ordered by `created_at DESC, id DESC`.
 *
 * @param def - Entity definition.
 * @param limit - Maximum rows to return.
 * @param offset - Row offset for pagination.
 * @returns Parameterized SQL query.
 */
export function listEntity(def: EntityDef, limit: number, offset: number): EntityQuery {
  return {
    sql: `SELECT * FROM ${def.table} WHERE archived_at IS NULL ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    params: [limit, offset],
  };
}

const AUDIT_SORT_COLUMNS = ["id", "created_at", "updated_at"] as const;

/**
 * Returns the allow-listed column names permitted in `ORDER BY` for an entity.
 *
 * @param def - Entity definition.
 * @returns Array of sortable column names.
 */
export function sortableColumns(def: EntityDef): string[] {
  return [...AUDIT_SORT_COLUMNS, ...def.fields];
}

function searchColumn(def: EntityDef): string {
  return def.table === "domains" ? "hostname" : "name";
}

function stateColumn(def: EntityDef): string | null {
  if (def.fields.includes("state")) return "state";
  if (def.fields.includes("status")) return "status";
  return null;
}

/** Filter parameters supported by entity list and count queries. */
export interface EntityListFilter {
  search?: string;
  state?: string;
  group?: string;
  source?: string;
  network?: string;
  landing?: string;
  campaignId?: string;
  favourite?: boolean;
}

function appendSearchWhere(def: EntityDef, search: string | undefined, clauses: string[], params: unknown[]): void {
  if (!search) return;
  if (def.table === "flows") {
    clauses.push(
      `(instr(lower(name), lower(?)) > 0
        OR (flows.offer_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM offers o1 WHERE CAST(o1.id AS TEXT) = flows.offer_id
            AND instr(lower(o1.name), lower(?)) > 0))
        OR EXISTS (
          SELECT 1 FROM flow_offer_pool p JOIN offers o2 ON o2.id = p.offer_id
            WHERE p.flow_id = flows.id AND instr(lower(o2.name), lower(?)) > 0))`,
    );
    params.push(search, search, search);
    return;
  }
  clauses.push(`instr(lower(${searchColumn(def)}), lower(?)) > 0`);
  params.push(search);
}

function appendRelationWhere(def: EntityDef, filter: EntityListFilter, clauses: string[], params: unknown[]): void {
  if (filter.group && def.fields.includes("group_name")) {
    clauses.push("group_name = ?");
    params.push(filter.group);
  }
  if (filter.source && def.fields.includes("default_source_id")) {
    clauses.push("default_source_id = ?");
    params.push(filter.source);
  }
  if (filter.network && def.fields.includes("network_id")) {
    clauses.push("network_id = ?");
    params.push(filter.network);
  }
  if (filter.landing && def.table === "offers") {
    clauses.push("EXISTS (SELECT 1 FROM flows f WHERE f.landing_id = ? AND f.offer_id = CAST(offers.id AS TEXT))");
    params.push(filter.landing);
  }
}

/**
 * Builds the SQL `WHERE` clause and bind parameters for an entity list filter.
 *
 * @param def - Entity definition.
 * @param filter - Active list filter criteria.
 * @param effectiveState - Optional SQL expression overriding the default state column.
 * @returns Object containing the `WHERE` predicate SQL and bound parameters.
 */
export function listWhere(
  def: EntityDef,
  filter: EntityListFilter,
  effectiveState?: string,
): { sql: string; params: unknown[] } {
  const clauses = ["archived_at IS NULL"];
  const params: unknown[] = [];
  appendSearchWhere(def, filter.search, clauses, params);
  if (filter.state && stateColumn(def)) {
    clauses.push(`${effectiveState ?? stateColumn(def)} = ?`);
    params.push(filter.state);
  }
  appendRelationWhere(def, filter, clauses, params);
  if (filter.campaignId && def.table === "flows") {
    clauses.push(flowVisibleForCampaignSql("flows"));
    params.push(filter.campaignId, filter.campaignId);
  } else if (filter.campaignId && def.fields.includes("campaign_id")) {
    clauses.push("campaign_id = ?");
    params.push(filter.campaignId);
  }
  if (def.table === "flows" && filter.favourite !== undefined) {
    clauses.push("is_favourite = ?");
    params.push(filter.favourite ? 1 : 0);
  }
  return { sql: clauses.join(" AND "), params };
}

/**
 * Builds a paginated, filtered, and sorted entity list query.
 *
 * @param def - Entity definition.
 * @param limit - Page size limit.
 * @param offset - Row offset.
 * @param filter - Optional filter criteria.
 * @param sort - Allow-listed sort column (default `created_at`).
 * @param order - Sort direction (`asc` or `desc`).
 * @returns Parameterized SQL query.
 */
export function listEntityPaged(
  def: EntityDef,
  limit: number,
  offset: number,
  filter: EntityListFilter = {},
  sort = "created_at",
  order: "asc" | "desc" = "desc",
): EntityQuery {
  const dir = order === "asc" ? "ASC" : "DESC";
  const scoped = def.table === "flows" && !!filter.campaignId;
  const effectiveState = scoped ? linkedFlowColumns("flows", "cf").state : undefined;
  const where = listWhere(def, filter, effectiveState);
  if (!scoped) {
    return {
      sql: `SELECT *${def.table === "flows" ? `, ${flowCampaignIdsSql()} AS campaign_ids` : ""} FROM ${def.table} WHERE ${where.sql} ORDER BY ${sort} ${dir}, id DESC LIMIT ? OFFSET ?`,
      params: [...where.params, limit, offset],
    };
  }
  return {
    sql: `SELECT ${flowRowColumns("flows", "cf")}, COALESCE(cf.state, flows.state) AS association_state,
      ${flowCampaignIdsSql()} AS campaign_ids FROM flows
      LEFT JOIN campaign_flows cf ON cf.flow_id = flows.id AND cf.campaign_id = ?
      WHERE ${where.sql}
      ORDER BY ${sort} ${dir}, flows.id DESC LIMIT ? OFFSET ?`,
    params: [filter.campaignId, ...where.params, limit, offset],
  };
}

/**
 * Builds a filtered row count query for an entity.
 *
 * @param def - Entity definition.
 * @param filter - Optional filter criteria.
 * @returns Parameterized SQL query returning `{ n: number }`.
 */
export function countEntityFiltered(def: EntityDef, filter: EntityListFilter = {}): EntityQuery {
  const scoped = def.table === "flows" && !!filter.campaignId;
  const effectiveState = scoped ? linkedFlowColumns("flows", "cf").state : undefined;
  const where = listWhere(def, filter, effectiveState);
  if (!scoped) return { sql: `SELECT COUNT(*) AS n FROM ${def.table} WHERE ${where.sql}`, params: where.params };
  return {
    sql: `SELECT COUNT(*) AS n FROM flows
      LEFT JOIN campaign_flows cf ON cf.flow_id = flows.id AND cf.campaign_id = ?
      WHERE ${where.sql}`,
    params: [filter.campaignId, ...where.params],
  };
}

/**
 * Builds a query to fetch a single unarchived entity row by ID.
 *
 * @param def - Entity definition.
 * @param id - Entity ID.
 * @returns Parameterized SQL query.
 */
export function getEntityById(def: EntityDef, id: string): EntityQuery {
  return { sql: `SELECT * FROM ${def.table} WHERE id = ? AND archived_at IS NULL`, params: [id] };
}

/**
 * Builds a soft-delete (archive) query for an unarchived entity row.
 *
 * @param def - Entity definition.
 * @param id - Entity ID.
 * @returns Parameterized SQL query.
 */
export function archiveEntity(def: EntityDef, id: string): EntityQuery {
  return {
    sql: `UPDATE ${def.table} SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND archived_at IS NULL`,
    params: [id],
  };
}

/**
 * Builds a query to restore an archived entity row.
 *
 * @param def - Entity definition.
 * @param id - Entity ID.
 * @returns Parameterized SQL query.
 */
export function restoreEntity(def: EntityDef, id: string): EntityQuery {
  return {
    sql: `UPDATE ${def.table} SET archived_at = NULL,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND archived_at IS NOT NULL`,
    params: [id],
  };
}

/**
 * Builds a query to permanently delete a single archived entity row.
 *
 * @param def - Entity definition.
 * @param id - Entity ID.
 * @returns Parameterized SQL query.
 */
export function purgeEntity(def: EntityDef, id: string): EntityQuery {
  return { sql: `DELETE FROM ${def.table} WHERE id = ? AND archived_at IS NOT NULL`, params: [id] };
}

/**
 * Builds a query to list archived rows for an entity, optionally paginated.
 *
 * @param def - Entity definition.
 * @param pagination - Optional limit and offset for paginated archive queries.
 * @returns Parameterized SQL query.
 */
export function listArchived(def: EntityDef, pagination?: { limit: number; offset?: number }): EntityQuery {
  const baseSql = `SELECT * FROM ${def.table} WHERE archived_at IS NOT NULL ORDER BY archived_at DESC, id DESC`;
  if (!pagination) {
    return { sql: baseSql, params: [] };
  }
  return {
    sql: `${baseSql} LIMIT ? OFFSET ?`,
    params: [pagination.limit, pagination.offset ?? 0],
  };
}

/**
 * Builds a query to count all archived rows for an entity.
 *
 * @param def - Entity definition.
 * @returns Parameterized SQL query.
 */
export function countArchived(def: EntityDef): EntityQuery {
  return { sql: `SELECT COUNT(*) AS n FROM ${def.table} WHERE archived_at IS NOT NULL`, params: [] };
}

/**
 * Builds a query to permanently delete archived rows older than `cutoff`.
 *
 * @param def - Entity definition.
 * @param cutoff - ISO-8601 timestamp cutoff.
 * @returns Parameterized SQL query.
 */
export function purgeExpired(def: EntityDef, cutoff: string): EntityQuery {
  return { sql: `DELETE FROM ${def.table} WHERE archived_at IS NOT NULL AND archived_at < ?`, params: [cutoff] };
}

/**
 * Builds a query to permanently delete all archived rows for an entity.
 *
 * @param def - Entity definition.
 * @returns Parameterized SQL query.
 */
export function purgeAllArchived(def: EntityDef): EntityQuery {
  return { sql: `DELETE FROM ${def.table} WHERE archived_at IS NOT NULL`, params: [] };
}
