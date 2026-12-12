/**
 * src/lib/v1-entities.ts —— /api/v1/entities/:type 只读原子查询适配器（SSOT 白名单表映射，0 裸 SQL）。
 * 严守 D1 单一入口（src/infra/db/），不返回已归档记录与任何敏感密钥字段。
 */
import { queryAll, queryOne, type DbLike } from "../infra/db";

export const V1_READABLE_ENTITY_TYPES = ["campaign", "offer", "flow", "landing", "source", "network"] as const;
export type V1ReadableEntityType = (typeof V1_READABLE_ENTITY_TYPES)[number];

interface EntityTableSpec {
  table: string;
  stateCol: string | null;
  selectCols: string;
}

const ENTITY_SPECS: Record<V1ReadableEntityType, EntityTableSpec> = {
  campaign: {
    table: "campaigns",
    stateCol: "state",
    selectCols: "CAST(id AS TEXT) AS id, name, state, alias, updated_at",
  },
  offer: {
    table: "offers",
    stateCol: "status",
    selectCols: "CAST(id AS TEXT) AS id, name, status AS state, url, payout, currency, updated_at",
  },
  flow: {
    table: "flows",
    stateCol: "state",
    selectCols: "CAST(id AS TEXT) AS id, CAST(campaign_id AS TEXT) AS campaign_id, name, state, position, weight",
  },
  landing: {
    table: "landings",
    stateCol: "state",
    selectCols: "CAST(id AS TEXT) AS id, name, state, type, url, updated_at",
  },
  source: {
    table: "sources",
    stateCol: null,
    selectCols: "CAST(id AS TEXT) AS id, name, updated_at",
  },
  network: {
    table: "networks",
    stateCol: null,
    selectCols: "CAST(id AS TEXT) AS id, name, updated_at",
  },
};

export function parseV1ReadableEntityType(raw: string | undefined): V1ReadableEntityType | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  return (V1_READABLE_ENTITY_TYPES as readonly string[]).includes(norm) ? (norm as V1ReadableEntityType) : null;
}

export async function listV1Entities(
  db: DbLike,
  type: V1ReadableEntityType,
  opts: { state?: string; limit?: number } = {},
): Promise<Record<string, unknown>[]> {
  const spec = ENTITY_SPECS[type];
  const limit = Math.min(Math.max(1, Math.trunc(opts.limit ?? 50)), 100);
  const where: string[] = ["archived_at IS NULL"];
  const params: unknown[] = [];

  if (opts.state && spec.stateCol) {
    where.push(`${spec.stateCol} = ?`);
    params.push(opts.state.trim());
  }
  params.push(limit);

  const sql = `SELECT ${spec.selectCols} FROM ${spec.table} WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`;
  return queryAll<Record<string, unknown>>(db, sql, params);
}

export async function getV1EntityById(
  db: DbLike,
  type: V1ReadableEntityType,
  id: string,
): Promise<Record<string, unknown> | null> {
  const spec = ENTITY_SPECS[type];
  const trimmed = id.trim();
  if (!trimmed || trimmed.length > 128) return null;
  const sql = `SELECT ${spec.selectCols} FROM ${spec.table} WHERE CAST(id AS TEXT) = ? AND archived_at IS NULL LIMIT 1`;
  return queryOne<Record<string, unknown>>(db, sql, [trimmed]);
}
