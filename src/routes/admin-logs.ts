// routes/admin-logs.ts —— Maintenance → Logs 的清理入口（#14）。
// POST /api/admin/logs/clean
//   body: { scope: "system" | "postbacks" | "traffic", before: ISO }
//   system  → 删除 rollup_runs 里 updated_at < before 的行（D1，可删）
//   postbacks → 403：Received 转化历史读取 D1 conversions，此端点不提供清理能力。
//   traffic   → 403：Analytics Engine 没有删除 API，只能按保留期自然过期。
//   UI 侧同步禁用这两类历史的清理入口。
// 鉴权：/api/admin/* 全局 requireAdmin（src/app.ts），本路由不重复。
import { Hono } from "hono";

import type { Env } from "../types";
import { executeSql, queryAll } from "../infra/db";
import { parseLogFilters, readPostbackLogs } from "../lib/postback-log";
import { parseLogSearch } from "../lib/log-search";
import { retryPostbackOutboxItem } from "../lib/postback-outbox";
import { batchInsertAdminLogs } from "../lib/admin-logs";
import { safeQueryError } from "../lib/query-error";

const escapeSqlLike = (value: string) => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);

export const adminLogs = new Hono<{ Bindings: Env }>();

// 系统日志不隐藏任何 category：所有进出（postback 入站/出站/忽略、s2s、click_404/click_blocked、cron、maintenance、auth、alarm、capi、ipdb、settings、user 等）全部可查，支持按 category/action/level/q 筛选。
interface SystemAdminLogRow {
  id: number;
  category: string;
  entity_type: string | null;
  entity_id: string | null;
  action: string;
  method: string | null;
  url: string | null;
  status: number | null;
  error: string | null;
  metadata: string | null;
  created_at: string;
}

const VALID_TOKEN_RE = /^[a-zA-Z0-9._-]{1,64}$/;

function buildSystemLogQuery(opts: {
  until: string;
  before?: string;
  category?: string;
  action?: string;
  level?: "ok" | "error";
  q?: string;
  limit: number;
}) {
  const where = ["created_at < ?"];
  const params: (string | number)[] = [opts.until];
  if (opts.before) {
    where.push("created_at < ?");
    params.push(opts.before);
  }
  if (opts.category) {
    where.push("category = ?");
    params.push(opts.category);
  }
  if (opts.action) {
    where.push("action = ?");
    params.push(opts.action);
  }
  if (opts.level === "error") where.push("(status >= 400 OR error IS NOT NULL)");
  else if (opts.level === "ok") where.push("(status IS NULL OR status < 400) AND error IS NULL");
  if (opts.q) {
    const like = `%${escapeSqlLike(opts.q)}%`;
    where.push(
      "(category LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR COALESCE(method, '') LIKE ? ESCAPE '\\' OR COALESCE(entity_id, '') LIKE ? ESCAPE '\\' OR COALESCE(url, '') LIKE ? ESCAPE '\\' OR COALESCE(error, '') LIKE ? ESCAPE '\\' OR COALESCE(metadata, '') LIKE ? ESCAPE '\\')",
    );
    params.push(like, like, like, like, like, like, like);
  }
  params.push(opts.limit + 1);
  return {
    sql: `SELECT id, category, entity_type, entity_id, action, method, url, status, error, metadata, created_at
          FROM admin_logs WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`,
    params,
  };
}

type ParsedSystemLogParams =
  | {
      ok: true;
      limit: number;
      level?: "ok" | "error";
      category?: string;
      action?: string;
      q?: string;
      until: string;
      before?: string;
    }
  | { ok: false; error: string };

function parseOptionalToken(
  raw: string | undefined,
  name: string,
): { ok: true; value?: string } | { ok: false; error: string } {
  const trimmed = raw?.trim();
  if (!trimmed) return { ok: true, value: undefined };
  return VALID_TOKEN_RE.test(trimmed) ? { ok: true, value: trimmed } : { ok: false, error: `bad ${name}` };
}

function parseSystemLogRequest(c: {
  req: { query(name: string): string | undefined; queries(name: string): string[] | undefined };
}): ParsedSystemLogParams {
  const limit = Number(c.req.query("limit") ?? 100);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    return { ok: false, error: "bad limit, 1..200 required" };
  }
  const rawLevel = c.req.query("level");
  if (rawLevel !== undefined && rawLevel !== "ok" && rawLevel !== "error") {
    return { ok: false, error: "bad level, ok|error required" };
  }
  const category = parseOptionalToken(c.req.query("category"), "category");
  if (!category.ok) return category;
  const action = parseOptionalToken(c.req.query("action"), "action");
  if (!action.ok) return action;
  try {
    const q = parseLogSearch(c.req.queries("q"));
    return {
      ok: true,
      limit,
      level: rawLevel,
      category: category.value,
      action: action.value,
      q,
      until: c.req.query("until_iso") ?? new Date().toISOString(),
      before: c.req.query("before"),
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

adminLogs.get("/system", async (c) => {
  c.header("Cache-Control", "no-store");
  const parsed = parseSystemLogRequest(c);
  if (!parsed.ok) return c.json({ ok: false, error: parsed.error }, 400);
  const query = buildSystemLogQuery(parsed);
  try {
    const [rows, categoryRows] = await Promise.all([
      queryAll<SystemAdminLogRow>(c.env.DB, query.sql, query.params),
      queryAll<{ category: string }>(c.env.DB, "SELECT DISTINCT category FROM admin_logs ORDER BY category ASC"),
    ]);
    const logs = rows.slice(0, parsed.limit).map((r) => ({
      id: r.id,
      category: r.category,
      entityType: r.entity_type,
      entityId: r.entity_id,
      action: r.action,
      method: r.method,
      url: r.url,
      status: r.status,
      error: r.error,
      metadata: r.metadata,
      createdAt: r.created_at,
    }));
    return c.json({
      ok: true,
      logs,
      categories: categoryRows.map((r) => r.category),
      next_before: rows.length > parsed.limit ? (logs.at(-1)?.createdAt ?? null) : null,
    });
  } catch {
    return c.json({ ok: false, status: 502, error: "System logs unavailable" }, 502);
  }
});

for (const [path, view] of [
  ["/s2s/queue", "queue"],
  ["/s2s", "attempts"],
] as const) {
  adminLogs.get(path, async (c) => {
    c.header("Cache-Control", "no-store");
    let filters;
    try {
      filters = parseLogFilters(new URL(c.req.url).searchParams, view);
    } catch {
      return c.json({ ok: false, status: 400, error: "Invalid S2S log filters" }, 400);
    }
    try {
      return c.json(await readPostbackLogs(c.env.DB, view, filters));
    } catch {
      return c.json({ ok: false, status: 502, error: "S2S logs unavailable" }, 502);
    }
  });
}

// #1188 F10：S2S 终态失败人工重发入口（受 /api/admin/* 全局 requireAdmin 保护）。
adminLogs.post("/s2s/:id/retry", async (c) => {
  c.header("Cache-Control", "no-store");
  const rawId = c.req.param("id");
  const id = Number(rawId);
  if (!/^[1-9]\d*$/.test(rawId) || !Number.isSafeInteger(id)) {
    return c.json({ ok: false, status: 400, error: "Invalid outbox id" }, 400);
  }
  try {
    const result = await retryPostbackOutboxItem(c.env.DB, id);
    if (!result.ok) {
      if (result.code === "not_found") {
        return c.json({ ok: false, status: 404, error: "Outbox task not found" }, 404);
      }
      return c.json(
        {
          ok: false,
          status: 409,
          error: `Outbox task in state '${result.currentState ?? "unknown"}' cannot be retried`,
        },
        409,
      );
    }
    await batchInsertAdminLogs(c.env.DB, [
      {
        category: "s2s",
        action: "manual_retry",
        entityType: result.row.entityType ?? undefined,
        entityId: result.row.entityId ?? undefined,
        status: 200,
        metadata: JSON.stringify({
          outboxId: result.row.id,
          conversionId: result.row.conversionId,
          previousState: result.row.previousState,
        }),
      },
    ]);
    return c.json({ ok: true, id: result.row.id, state: result.row.state, attempts: result.row.attempts });
  } catch {
    return c.json({ ok: false, status: 502, error: "S2S retry failed" }, 502);
  }
});

/** 此端点支持的清理范围；拒绝原因与各类历史的实际边界一致。 */
const SCOPES = {
  system: { deletable: true, table: "rollup_runs" },
  postbacks: { deletable: false, reason: "Received conversion history has no clean API" },
  traffic: {
    deletable: false,
    reason: "Traffic log is stored in Analytics Engine and cannot be deleted; it expires by retention only",
  },
} as const;

type Scope = keyof typeof SCOPES;

function isScope(v: unknown): v is Scope {
  return typeof v === "string" && Object.hasOwn(SCOPES, v);
}

adminLogs.post("/clean", async (c) => {
  c.header("Cache-Control", "no-store");

  let body: { scope?: unknown; before?: unknown };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ ok: false, status: 400, error: "JSON body required" }, 400);
  }
  if (!isScope(body.scope)) {
    return c.json({ ok: false, status: 400, error: "scope must be one of: system, postbacks, traffic" }, 400);
  }
  const before = typeof body.before === "string" ? body.before.trim() : "";
  const ts = Date.parse(before);
  if (!before || Number.isNaN(ts)) {
    return c.json({ ok: false, status: 400, error: "before must be an ISO timestamp" }, 400);
  }

  const scope = SCOPES[body.scope];
  if (!scope.deletable) {
    return c.json(
      {
        ok: false,
        status: 403,
        error: scope.reason,
      },
      403,
    );
  }

  try {
    const res = await executeSql(c.env.DB, `DELETE FROM ${scope.table} WHERE updated_at < ?`, [before]);
    return c.json({ ok: true, scope: body.scope, deleted: res.changes, before });
  } catch {
    return c.json({ ok: false, status: 502, ...safeQueryError(c) }, 502);
  }
});
