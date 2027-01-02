/**
 * src/infra/db/index.ts —— D1 数据访问唯一入口门面（#719 后端四层依赖：infra 层）。
 *
 * 为什么存在：
 *   - 全仓此前有 93 个非测试文件、427 处直接调用 `db.prepare(...)`，且 `primary()` /
 *     `withSession()` 判空逻辑在 6 个文件里重复拷贝。
 *   - 统一收敛到本模块后，可集中保证：
 *       1) D1 99-bind 参数上限守卫与 `IN (...)` 自动分块（避免运行时 `too many SQL variables`）；
 *       2) `withSession` 读写会话一致性与测试桩降级；
 *       3) 统一 `changes` / `results` 归一化，避免各路由重复写 `Number(res.meta?.changes ?? 0)`。
 *
 * 迁移原则（expand-only、零行为变更）：
 *   - 兼容 `D1Database`、`D1DatabaseSession` 与本地 SQLite 测试桩；
 *   - 热路径如需自管 `Promise.all` / `withSession("first-unconstrained")`，可直接传入 session 调用本模块函数。
 */
import type { D1Database, D1PreparedStatement, D1Result } from "@cloudflare/workers-types";

export {
  adminReadMode,
  adminReadSession,
  d1BookmarkOf,
  hotPathReadMode,
  hotPathSession,
  parseD1Bookmark,
  type HotPathReadMode,
} from "../../lib/hot-path-session";
export { isUniqueError } from "../../modules/shared/db-util";

/** Cloudflare D1 / SQLite 单条语句安全绑定参数上限（留余量给额外绑定参数）。 */
export const D1_MAX_BIND_PARAMS = 99;
export const D1_SAFE_IN_CHUNK = 90;

export type DbSessionConstraint = "first-primary" | "first-unconstrained" | (string & {});

export type DbLike = Pick<D1Database, "prepare"> & Partial<Pick<D1Database, "batch" | "withSession">>;

export interface ExecuteResult {
  success: boolean;
  changes: number;
  lastRowId: number | null;
}

/**
 * 获取指定约束的 D1 会话；无 `withSession`（本地 SQLite 测试桩）时原样返回。
 * 替代此前分散在 6 个文件里的重复 `primary(db)` 实现。
 */
export function dbSession<T extends DbLike>(db: T, constraint: DbSessionConstraint = "first-primary"): T {
  if (typeof db.withSession !== "function") return db;
  return db.withSession(constraint) as unknown as T;
}

/** 构造并绑定一条 D1PreparedStatement（带 99 参数上限校验）。 */
export function prepareStmt(db: DbLike, sql: string, params: readonly unknown[] = []): D1PreparedStatement {
  if (params.length > D1_MAX_BIND_PARAMS) {
    throw new Error(`D1 bind limit exceeded: ${params.length} > ${D1_MAX_BIND_PARAMS}`);
  }
  const stmt = db.prepare(sql);
  if (params.length > 0) return stmt.bind(...params);
  // 兼容部分测试桩只在 bind() 后暴露 .first() / .all() 的写法。
  return typeof (stmt as { first?: unknown }).first === "function" || typeof stmt.bind !== "function"
    ? stmt
    : stmt.bind();
}

/** 查询多行（返回归一化数组，无结果返回 `[]`）。 */
export async function queryAll<T = Record<string, unknown>>(
  db: DbLike,
  sql: string,
  params: readonly unknown[] = [],
): Promise<T[]> {
  const res = await prepareStmt(db, sql, params).all<T>();
  return res.results ?? [];
}

export interface QueryOneMetaResult<T> {
  row: T | null;
  servedByRegion: string | null;
  rowsRead: number | null;
}

/** 查询单行并返回 D1 执行元数据（served_by_region / rows_read），供全球读副本可观测打点。 */
export async function queryOneWithMeta<T = Record<string, unknown>>(
  db: DbLike,
  sql: string,
  params: readonly unknown[] = [],
): Promise<QueryOneMetaResult<T>> {
  const res = await prepareStmt(db, sql, params).all<T>();
  const meta = (res.meta ?? {}) as Record<string, unknown>;
  const servedByRegion =
    typeof meta.served_by_region === "string" && meta.served_by_region ? meta.served_by_region : null;
  const rowsRead = typeof meta.rows_read === "number" && Number.isFinite(meta.rows_read) ? meta.rows_read : null;
  return {
    row: res.results?.[0] ?? null,
    servedByRegion,
    rowsRead,
  };
}

/** 查询单行（无结果返回 `null`）。 */
export async function queryOne<T = Record<string, unknown>>(
  db: DbLike,
  sql: string,
  params: readonly unknown[] = [],
): Promise<T | null> {
  const row = await prepareStmt(db, sql, params).first<T>();
  return row ?? null;
}

/** 执行写操作（INSERT / UPDATE / DELETE），返回统一影响的 `changes` 与 `lastRowId`。 */
export async function executeSql(db: DbLike, sql: string, params: readonly unknown[] = []): Promise<ExecuteResult> {
  const res = await prepareStmt(db, sql, params).run();
  const rawLastRowId = res.meta?.last_row_id;
  return {
    success: Boolean(res.success ?? true),
    changes: Number(res.meta?.changes ?? 0),
    lastRowId: typeof rawLastRowId === "number" ? rawLastRowId : null,
  };
}

/** 批量执行语句（空数组不触碰 DB，直接返回 `[]`）。 */
export async function executeBatch<T = unknown>(
  db: DbLike,
  statements: readonly D1PreparedStatement[],
): Promise<D1Result<T>[]> {
  if (statements.length === 0) return [];
  if (typeof db.batch === "function") {
    return (await db.batch([...statements])) as D1Result<T>[];
  }
  const out: D1Result<T>[] = [];
  for (const stmt of statements) {
    out.push((await stmt.all<T>()) as D1Result<T>);
  }
  return out;
}

/**
 * 自动分块的 `IN (...)` 查询：当 `ids.length > chunkSize` 时自动拆成多批执行并合并结果，
 * 彻底消除 D1 99-bind 参数超限报错。
 */
export async function chunkedInQuery<T = Record<string, unknown>>(
  db: DbLike,
  buildSql: (placeholders: string) => string,
  ids: readonly unknown[],
  extraParams: readonly unknown[] = [],
  chunkSize = D1_SAFE_IN_CHUNK,
): Promise<T[]> {
  if (ids.length === 0) return [];
  const maxChunk = Math.max(1, Math.min(chunkSize, D1_MAX_BIND_PARAMS - extraParams.length));
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += maxChunk) {
    const slice = ids.slice(i, i + maxChunk);
    const placeholders = slice.map(() => "?").join(",");
    const rows = await queryAll<T>(db, buildSql(placeholders), [...slice, ...extraParams]);
    out.push(...rows);
  }
  return out;
}
