/**
 * src/lib/v1-entities.ts —— /api/v1/entities/:type 只读原子查询适配器（SSOT 白名单表映射，0 裸 SQL）。
 * 严守 D1 单一入口（src/infra/db/），不返回已归档记录与任何敏感密钥字段。
 */
import { z } from "zod";
import { prepareStmt, queryAll, queryOne, type DbLike } from "../infra/db";
import { executeIdempotentWrite, type IdempotentWriteOutcome, type WriteEnvelopeHeaders } from "./v1-write-guard";

export const V1_READABLE_ENTITY_TYPES = ["campaign", "offer", "flow", "landing", "source", "network"] as const;
export type V1ReadableEntityType = (typeof V1_READABLE_ENTITY_TYPES)[number];

export const V1_PATCHABLE_ENTITY_TYPES = ["campaign", "offer", "flow", "landing"] as const;
export type V1PatchableEntityType = (typeof V1_PATCHABLE_ENTITY_TYPES)[number];

export const v1EntityPatchSchema = z
  .object({
    state: z.enum(["active", "inactive", "paused"]).optional(),
    name: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .refine((val) => val.state !== undefined || val.name !== undefined, {
    message: "At least one of state or name must be provided",
  });
export type V1EntityPatchInput = z.infer<typeof v1EntityPatchSchema>;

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

export function parseV1PatchableEntityType(raw: string | undefined): V1PatchableEntityType | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  return (V1_PATCHABLE_ENTITY_TYPES as readonly string[]).includes(norm) ? (norm as V1PatchableEntityType) : null;
}

export interface V1EntityPatchResult {
  type: V1PatchableEntityType;
  id: string;
  dryRun: boolean;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

function normalizePersistedState(type: V1PatchableEntityType, state: "active" | "inactive" | "paused"): string {
  if (type === "offer") {
    return state === "active" ? "active" : "paused";
  }
  return state === "active" ? "active" : "inactive";
}

export const v1EntityCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    state: z.enum(["active", "inactive", "paused"]).optional(),
    status: z.enum(["active", "paused"]).optional(),
    alias: z.string().trim().min(1).max(128).optional(),
    url: z
      .string()
      .trim()
      .url()
      .refine((u) => u.startsWith("https://"), { message: "url must start with https://" })
      .optional(),
  })
  .strict();
export type V1EntityCreateInput = z.infer<typeof v1EntityCreateSchema>;

export const V1_CREATABLE_ENTITY_TYPES = ["campaign", "offer"] as const;
export type V1CreatableEntityType = (typeof V1_CREATABLE_ENTITY_TYPES)[number];

export function parseV1CreatableEntityType(raw: string | undefined): V1CreatableEntityType | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  return (V1_CREATABLE_ENTITY_TYPES as readonly string[]).includes(norm) ? (norm as V1CreatableEntityType) : null;
}

export interface V1EntityCreateResult {
  type: V1CreatableEntityType;
  dryRun: boolean;
  item: Record<string, unknown>;
}

export async function createV1EntityIdempotent(
  db: DbLike,
  params: {
    type: V1CreatableEntityType;
    input: V1EntityCreateInput;
    headers: WriteEnvelopeHeaders;
    route: string;
  },
): Promise<IdempotentWriteOutcome<V1EntityCreateResult>> {
  const nowIso = new Date().toISOString();
  const id = Math.floor(Date.now() % 1_000_000_000);
  const spec = ENTITY_SPECS[params.type];

  let item: Record<string, unknown>;
  let insertSql: string;
  let binds: unknown[];

  if (params.type === "campaign") {
    const state = params.input.state === "active" ? "active" : "inactive";
    item = { id: String(id), name: params.input.name, state, alias: params.input.alias ?? null, updated_at: nowIso };
    insertSql = `INSERT INTO ${spec.table} (id, name, state, alias, updated_at) VALUES (?, ?, ?, ?, ?)`;
    binds = [id, params.input.name, state, params.input.alias ?? null, nowIso];
  } else {
    const status = params.input.status ?? (params.input.state === "active" ? "active" : "paused");
    const url = params.input.url ?? "https://offer.invalid";
    item = { id: String(id), name: params.input.name, state: status, url, updated_at: nowIso };
    insertSql = `INSERT INTO ${spec.table} (id, name, url, status, updated_at) VALUES (?, ?, ?, ?, ?)`;
    binds = [id, params.input.name, url, status, nowIso];
  }

  return executeIdempotentWrite<V1EntityCreateResult>(db, {
    headers: params.headers,
    method: "POST",
    path: params.route,
    payload: { type: params.type, ...params.input },
    plan: () => ({
      statusCode: params.headers.dryRun ? 200 : 201,
      responseBody: { type: params.type, dryRun: params.headers.dryRun, item },
      statements: [prepareStmt(db, insertSql, binds)],
      revisions: [
        {
          entityType: params.type,
          entityId: String(id),
          action: "v1_entity_create",
          before: null,
          after: item,
          actorTrace: params.headers.actorTrace,
        },
      ],
    }),
  });
}

export interface V1EntityDeleteResult {
  type: V1PatchableEntityType;
  id: string;
  dryRun: boolean;
  archived: boolean;
  approvalId: string;
}

export async function deleteV1EntityIdempotent(
  db: DbLike,
  params: {
    type: V1PatchableEntityType;
    id: string;
    approvalId: string;
    headers: WriteEnvelopeHeaders;
    route: string;
  },
): Promise<{ found: false } | { found: true; outcome: IdempotentWriteOutcome<V1EntityDeleteResult> }> {
  const spec = ENTITY_SPECS[params.type];
  const existing = await getV1EntityById(db, params.type, params.id);
  if (!existing) return { found: false };

  const nowIso = new Date().toISOString();
  const stmt = prepareStmt(
    db,
    `UPDATE ${spec.table} SET archived_at = ? WHERE CAST(id AS TEXT) = ? AND archived_at IS NULL`,
    [nowIso, params.id.trim()],
  );
  const after = { ...existing, archived_at: nowIso };

  const outcome = await executeIdempotentWrite<V1EntityDeleteResult>(db, {
    headers: params.headers,
    method: "DELETE",
    path: params.route,
    payload: { type: params.type, id: params.id.trim(), approvalId: params.approvalId },
    plan: () => ({
      statusCode: 200,
      responseBody: {
        type: params.type,
        id: params.id.trim(),
        dryRun: params.headers.dryRun,
        archived: !params.headers.dryRun,
        approvalId: params.approvalId,
      },
      statements: [stmt],
      revisions: [
        {
          entityType: params.type,
          entityId: params.id.trim(),
          action: "v1_entity_delete",
          before: existing,
          after,
          actorTrace: `${params.headers.actorTrace}|apr:${params.approvalId}`,
        },
      ],
    }),
  });

  return { found: true, outcome };
}

export async function patchV1EntityIdempotent(
  db: DbLike,
  params: {
    type: V1PatchableEntityType;
    id: string;
    input: V1EntityPatchInput;
    headers: WriteEnvelopeHeaders;
    route: string;
  },
): Promise<{ found: false } | { found: true; outcome: IdempotentWriteOutcome<V1EntityPatchResult> }> {
  const spec = ENTITY_SPECS[params.type];
  const existing = await getV1EntityById(db, params.type, params.id);
  if (!existing) return { found: false };

  const sets: string[] = [];
  const binds: unknown[] = [];
  const after: Record<string, unknown> = { ...existing };

  if (params.input.state !== undefined && spec.stateCol) {
    const nextState = normalizePersistedState(params.type, params.input.state);
    sets.push(`${spec.stateCol} = ?`);
    binds.push(nextState);
    after.state = nextState;
  }
  if (params.input.name !== undefined) {
    sets.push("name = ?");
    binds.push(params.input.name);
    after.name = params.input.name;
  }
  const nowIso = new Date().toISOString();
  if (params.type !== "flow") {
    sets.push("updated_at = ?");
    binds.push(nowIso);
    after.updated_at = nowIso;
  }
  binds.push(params.id.trim());

  const updateStmt = prepareStmt(
    db,
    `UPDATE ${spec.table} SET ${sets.join(", ")} WHERE CAST(id AS TEXT) = ? AND archived_at IS NULL`,
    binds,
  );

  const outcome = await executeIdempotentWrite<V1EntityPatchResult>(db, {
    headers: params.headers,
    method: "PATCH",
    path: params.route,
    payload: { type: params.type, id: params.id.trim(), ...params.input },
    plan: () => ({
      statusCode: 200,
      responseBody: {
        type: params.type,
        id: params.id.trim(),
        dryRun: params.headers.dryRun,
        before: existing,
        after,
      },
      statements: [updateStmt],
      revisions: [
        {
          entityType: params.type,
          entityId: params.id.trim(),
          action: "v1_entity_patch",
          before: existing,
          after,
          actorTrace: params.headers.actorTrace,
        },
      ],
    }),
  });

  return { found: true, outcome };
}
