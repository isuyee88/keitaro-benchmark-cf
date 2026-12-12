// src/lib/v1-write-guard.ts —— V1 写操作三件套守卫（Idempotency-Key / X-Dry-Run / X-Actor-Trace）与 entity_revisions 原子记录。
//
// 契约：
//   - D1 访问只走 src/infra/db/（queryOne / executeBatch / prepareStmt / DbLike），禁止裸 .prepare()。
//   - X-Dry-Run: true 绝不查询或写入任何业务表、entity_revisions 或 api_idempotency_keys。
//   - 正式写通过单次 executeBatch 原子提交业务语句 + entity_revisions + api_idempotency_keys。
//   - 过期幂等键在同一 batch 内先按 `key = ? AND expires_at <= ?` 清理再 INSERT，保证并发活跃键碰撞触发 PK 约束
//     并回读返回 replayed 或 409 idempotency_payload_mismatch，避免静默覆盖。
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { Context } from "hono";

import { executeBatch, prepareStmt, queryOne, type DbLike } from "../infra/db";

const IDEMPOTENCY_KEY_RE = /^[\x21-\x7e]{1,128}$/;
const ACTOR_TRACE_RE = /^[\x21-\x7e]{1,192}$/;
const DEFAULT_TTL_SECONDS = 86_400;
const IDEMPOTENCY_CONFLICT_ERROR = "Idempotency-Key already used with different request payload";

export interface WriteEnvelopeHeaders {
  idempotencyKey: string;
  dryRun: boolean;
  actorTrace: string;
}

export interface EntityRevisionInput {
  id?: string;
  entityType: string;
  entityId: string;
  action: string;
  before: unknown;
  after: unknown;
  actorTrace: string;
  idempotencyKey?: string | null;
}

export type ParseWriteHeadersResult =
  { ok: true; headers: WriteEnvelopeHeaders } | { ok: false; status: 400; code: string; error: string };

export interface IdempotentWritePlan<T> {
  statusCode?: number;
  responseBody: T;
  statements: D1PreparedStatement[];
  revisions?: EntityRevisionInput[];
}

export type IdempotentWriteOutcome<T> =
  | { kind: "dry_run"; statusCode: number; body: T }
  | { kind: "committed"; statusCode: number; body: T; revisionIds: string[]; replayed: false }
  | { kind: "replayed"; statusCode: number; body: T; revisionId: string | null; replayed: true }
  | { kind: "conflict"; statusCode: 409; code: "idempotency_payload_mismatch"; error: string };

interface IdempotencyKeyRow {
  method: string;
  path: string;
  request_hash: string;
  status_code: number;
  response_json: string;
  revision_id: string | null;
  expires_at: string;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isIdempotencyKeyUniqueError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed:\s*api_idempotency_keys\.key/i.test(msg);
}

/** 校验并解析 V1 写操作必需头（Idempotency-Key / X-Actor-Trace / 可选 X-Dry-Run）。 */
export function parseWriteHeaders(c: Pick<Context, "req">): ParseWriteHeadersResult {
  const rawKey = c.req.header("Idempotency-Key");
  if (rawKey === undefined || rawKey.trim() === "") {
    return {
      ok: false,
      status: 400,
      code: "missing_idempotency_key",
      error: "Missing required Idempotency-Key header",
    };
  }
  const idempotencyKey = rawKey.trim();
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_idempotency_key",
      error: "Idempotency-Key must be 1..128 printable ASCII non-whitespace characters",
    };
  }

  const rawActor = c.req.header("X-Actor-Trace");
  if (rawActor === undefined || rawActor.trim() === "") {
    return {
      ok: false,
      status: 400,
      code: "missing_actor_trace",
      error: "Missing required X-Actor-Trace header",
    };
  }
  const actorTrace = rawActor.trim();
  if (!ACTOR_TRACE_RE.test(actorTrace)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_actor_trace",
      error: "X-Actor-Trace must be 1..192 printable ASCII non-whitespace characters",
    };
  }

  const rawDryRun = c.req.header("X-Dry-Run");
  let dryRun = false;
  if (rawDryRun !== undefined) {
    const normalized = rawDryRun.trim().toLowerCase();
    if (normalized === "true") {
      dryRun = true;
    } else if (normalized === "false") {
      dryRun = false;
    } else {
      return {
        ok: false,
        status: 400,
        code: "invalid_dry_run_header",
        error: "X-Dry-Run header must be 'true' or 'false'",
      };
    }
  }

  return {
    ok: true,
    headers: {
      idempotencyKey,
      dryRun,
      actorTrace,
    },
  };
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return canonicalizeValue((value as { toJSON: () => unknown }).toJSON());
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : canonicalizeValue(item)));
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    out[k] = canonicalizeValue(v);
  }
  return out;
}

/** 确定性递归键排序 JSON 序列化（数组保序、对象键按字典序、省略 undefined 属性）。 */
export function canonicalJson(value: unknown): string {
  const normalized = canonicalizeValue(value);
  return JSON.stringify(normalized) ?? "null";
}

/** 计算 `${METHOD}:${path}:${canonicalJson(payload)}` 的 SHA-256 十六进制摘要。 */
export async function hashRequestPayload(method: string, path: string, payload: unknown): Promise<string> {
  const input = `${method.toUpperCase()}:${path}:${canonicalJson(payload)}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return toHex(new Uint8Array(digest));
}

function serializeNullableJson(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const serialized = JSON.stringify(value);
  return serialized === undefined ? null : serialized;
}

/** 构造一条 entity_revisions 插入语句，未传 id 时自动生成 UUID。 */
export function revisionInsertStmt(db: DbLike, rev: EntityRevisionInput): { id: string; stmt: D1PreparedStatement } {
  const id = rev.id && rev.id.trim().length > 0 ? rev.id : crypto.randomUUID();
  const stmt = prepareStmt(
    db,
    `INSERT INTO entity_revisions (id, entity_type, entity_id, action, before_json, after_json, actor_trace, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      rev.entityType,
      rev.entityId,
      rev.action,
      serializeNullableJson(rev.before),
      serializeNullableJson(rev.after),
      rev.actorTrace,
      rev.idempotencyKey ?? null,
    ],
  );
  return { id, stmt };
}

async function readIdempotencyRow(db: DbLike, key: string): Promise<IdempotencyKeyRow | null> {
  return queryOne<IdempotencyKeyRow>(
    db,
    `SELECT method, path, request_hash, status_code, response_json, revision_id, expires_at
     FROM api_idempotency_keys WHERE key = ?`,
    [key],
  );
}

function resolveActiveRow<T>(
  row: IdempotencyKeyRow,
  upperMethod: string,
  path: string,
  requestHash: string,
): IdempotentWriteOutcome<T> {
  if (row.request_hash === requestHash && row.method === upperMethod && row.path === path) {
    return {
      kind: "replayed",
      statusCode: Number(row.status_code),
      body: JSON.parse(row.response_json) as T,
      revisionId: row.revision_id ?? null,
      replayed: true,
    };
  }
  return {
    kind: "conflict",
    statusCode: 409,
    code: "idempotency_payload_mismatch",
    error: IDEMPOTENCY_CONFLICT_ERROR,
  };
}

function buildIdempotencyStatements(
  db: DbLike,
  params: {
    key: string;
    upperMethod: string;
    path: string;
    requestHash: string;
    statusCode: number;
    responseJson: string;
    primaryRevisionId: string | null;
    nowIso: string;
    expiresIso: string;
  },
): [D1PreparedStatement, D1PreparedStatement] {
  const deleteExpiredStmt = prepareStmt(db, `DELETE FROM api_idempotency_keys WHERE key = ? AND expires_at <= ?`, [
    params.key,
    params.nowIso,
  ]);
  const insertIdempotencyStmt = prepareStmt(
    db,
    `INSERT INTO api_idempotency_keys
      (key, method, path, request_hash, status_code, response_json, revision_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.key,
      params.upperMethod,
      params.path,
      params.requestHash,
      params.statusCode,
      params.responseJson,
      params.primaryRevisionId,
      params.nowIso,
      params.expiresIso,
    ],
  );
  return [deleteExpiredStmt, insertIdempotencyStmt];
}

function buildRevisionStatements(
  db: DbLike,
  revisions: readonly EntityRevisionInput[] | undefined,
  idempotencyKey: string,
): { revisionIds: string[]; statements: D1PreparedStatement[] } {
  const built = (revisions ?? []).map((rev) =>
    revisionInsertStmt(db, {
      ...rev,
      idempotencyKey: rev.idempotencyKey !== undefined ? rev.idempotencyKey : idempotencyKey,
    }),
  );
  return {
    revisionIds: built.map((r) => r.id),
    statements: built.map((r) => r.stmt),
  };
}

function resolveExpiresIso(nowMs: number, ttlSeconds: number | undefined): string {
  const ttl = ttlSeconds ?? DEFAULT_TTL_SECONDS;
  if (!Number.isFinite(ttl) || ttl <= 0) {
    throw new Error("executeIdempotentWrite ttlSeconds must be a positive finite number");
  }
  return new Date(nowMs + ttl * 1000).toISOString();
}

/**
 * 执行带幂等、Dry-Run 预演与 entity_revisions 原子审计的写操作：
 *   - dryRun=true：只运行 plan() 并返回预演响应，绝不读写 D1 幂等/审计/业务表。
 *   - dryRun=false：先查活跃幂等键（命中则回放或 409 冲突）；否则在单次 executeBatch 中
 *     原子提交过期清理/插入 api_idempotency_keys + 业务语句 + entity_revisions。
 */
export async function executeIdempotentWrite<T>(
  db: DbLike,
  opts: {
    headers: WriteEnvelopeHeaders;
    method: string;
    path: string;
    payload: unknown;
    ttlSeconds?: number;
    nowMs?: number;
    plan: () => Promise<IdempotentWritePlan<T>> | IdempotentWritePlan<T>;
    dryRunBody?: (planned: IdempotentWritePlan<T>) => T;
  },
): Promise<IdempotentWriteOutcome<T>> {
  const upperMethod = opts.method.toUpperCase();
  const requestHash = await hashRequestPayload(upperMethod, opts.path, opts.payload);
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (opts.headers.dryRun) {
    const planned = await opts.plan();
    return {
      kind: "dry_run",
      statusCode: planned.statusCode ?? 200,
      body: opts.dryRunBody ? opts.dryRunBody(planned) : planned.responseBody,
    };
  }

  const existing = await readIdempotencyRow(db, opts.headers.idempotencyKey);
  if (existing && existing.expires_at > nowIso) {
    return resolveActiveRow<T>(existing, upperMethod, opts.path, requestHash);
  }

  const planned = await opts.plan();
  const statusCode = planned.statusCode ?? 200;
  const expiresIso = resolveExpiresIso(nowMs, opts.ttlSeconds);
  const { revisionIds, statements: revStmts } = buildRevisionStatements(
    db,
    planned.revisions,
    opts.headers.idempotencyKey,
  );
  const [deleteExpiredStmt, insertIdempotencyStmt] = buildIdempotencyStatements(db, {
    key: opts.headers.idempotencyKey,
    upperMethod,
    path: opts.path,
    requestHash,
    statusCode,
    responseJson: JSON.stringify(planned.responseBody),
    primaryRevisionId: revisionIds[0] ?? null,
    nowIso,
    expiresIso,
  });

  try {
    await executeBatch(db, [deleteExpiredStmt, insertIdempotencyStmt, ...planned.statements, ...revStmts]);
  } catch (err) {
    if (isIdempotencyKeyUniqueError(err)) {
      const raced = await readIdempotencyRow(db, opts.headers.idempotencyKey);
      if (raced && raced.expires_at > nowIso) {
        return resolveActiveRow<T>(raced, upperMethod, opts.path, requestHash);
      }
    }
    throw err;
  }

  return {
    kind: "committed",
    statusCode,
    body: planned.responseBody,
    revisionIds,
    replayed: false,
  };
}
