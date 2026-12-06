/**
 * src/infra/db/usage.ts —— D1 用量归因（#974 步骤 1 / S1 读放大取证）。
 *
 * 为什么存在：S0 基线只有全局「D1 行读 2,634/点击」，无法回答「哪个端点在读」。
 * `queryAll` 等入口拿得到 `res.meta.rows_read/rows_written/duration`，但没有地方汇总。
 *
 * 设计约束：
 *   - **默认关闭**：只有请求带 `x-d1-usage` 且与 `env.D1_USAGE_TOKEN` 相同时才包装 DB 绑定；
 *     未配置 token 或未带头时，生产行为与今天完全一致（零开销、零风险）。
 *   - 不改任何查询语义：包装层只读取 `meta`，不缓存、不重试、不改参数。
 *   - `first()` 不返回 meta（D1 只回行），只计 `queries`，`rowsRead` 因此是**下限**；文档与探针如实标注。
 *   - 每次请求独立 usage 对象（存在 Hono context 上），不使用模块级全局，避免并发串扰。
 */
import type { D1PreparedStatement, D1Result } from "@cloudflare/workers-types";

export interface DbUsage {
  queries: number;
  rowsRead: number;
  rowsWritten: number;
  /** D1 报告的累计 duration（毫秒，D1 侧口径，不等于 Worker 墙钟）。 */
  durationMs: number;
}

export function createDbUsage(): DbUsage {
  return { queries: 0, rowsRead: 0, rowsWritten: 0, durationMs: 0 };
}

export function addDbMeta(usage: DbUsage, meta: unknown): void {
  if (!meta || typeof meta !== "object") return;
  const m = meta as { rows_read?: unknown; rows_written?: unknown; duration?: unknown };
  usage.rowsRead += Number(m.rows_read ?? 0) || 0;
  usage.rowsWritten += Number(m.rows_written ?? 0) || 0;
  usage.durationMs += Number(m.duration ?? 0) || 0;
}

type AnyStatement = D1PreparedStatement & Record<string, unknown>;

/** 包装单条语句：`all`/`run` 读 meta，`bind` 返回值继续包装，`first` 只计数。 */
function wrapStatement(statement: AnyStatement, usage: DbUsage): AnyStatement {
  return new Proxy(statement, {
    get(target, prop) {
      if (prop === "all" || prop === "run" || prop === "raw") {
        return async (...args: unknown[]) => {
          const fn = target[prop as keyof AnyStatement] as (...a: unknown[]) => Promise<unknown>;
          const res = (await fn.apply(target, args)) as { meta?: unknown } | undefined;
          usage.queries += 1;
          addDbMeta(usage, res?.meta);
          return res;
        };
      }
      if (prop === "first") {
        return async (...args: unknown[]) => {
          const fn = target.first as unknown as (...a: unknown[]) => Promise<unknown>;
          usage.queries += 1;
          return fn.apply(target, args);
        };
      }
      if (prop === "bind") {
        return (...args: unknown[]) => {
          const fn = target.bind as unknown as (...a: unknown[]) => AnyStatement;
          return wrapStatement(fn.apply(target, args), usage);
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  }) as AnyStatement;
}

/** 包装 DB / Session：`prepare`、`batch`、`exec`、`withSession` 全部计入 usage。 */
export function wrapDbWithUsage<T extends object>(db: T, usage: DbUsage): T {
  const target = db as Record<string, unknown>;
  return new Proxy(db, {
    get(_target, prop) {
      if (prop === "prepare") {
        return (sql: string) => {
          const prepare = target.prepare as (s: string) => AnyStatement;
          return wrapStatement(prepare.call(db, sql), usage);
        };
      }
      if (prop === "batch") {
        return async (statements: unknown[]) => {
          const batch = target.batch as (s: unknown[]) => Promise<D1Result[]>;
          const res = await batch.call(db, statements);
          usage.queries += Array.isArray(statements) ? statements.length : 0;
          for (const item of res ?? []) addDbMeta(usage, (item as { meta?: unknown } | undefined)?.meta);
          return res;
        };
      }
      if (prop === "exec") {
        return async (sql: string) => {
          const exec = target.exec as (s: string) => Promise<unknown>;
          usage.queries += 1;
          return exec.call(db, sql);
        };
      }
      if (prop === "withSession") {
        return (constraint?: string) => {
          const withSession = target.withSession as (c?: string) => object;
          return wrapDbWithUsage(withSession.call(db, constraint), usage);
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(db) : value;
    },
  }) as T;
}

/** `Server-Timing` 友好的紧凑串：`q=4 r=123 w=0`。 */
export function formatDbUsage(usage: DbUsage): string {
  return `q=${usage.queries} r=${usage.rowsRead} w=${usage.rowsWritten}`;
}
