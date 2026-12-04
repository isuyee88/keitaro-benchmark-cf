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
import { parseLogFilters, readPostbackLogs } from "../lib/postback-log";
import { parseLogSearch } from "../lib/log-search";

const escapeSqlLike = (value: string) => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);

export const adminLogs = new Hono<{ Bindings: Env }>();

const SYSTEM_LOG_CATEGORIES = ["click_404", "click_blocked", "cron", "maintenance"] as const;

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

function buildSystemLogQuery(opts: {
  until: string;
  before?: string;
  level?: "ok" | "error";
  q?: string;
  limit: number;
}) {
  const placeholders = SYSTEM_LOG_CATEGORIES.map(() => "?").join(",");
  const where = [`category IN (${placeholders})`, "created_at < ?"];
  const params: (string | number)[] = [...SYSTEM_LOG_CATEGORIES, opts.until];
  if (opts.before) {
    where.push("created_at < ?");
    params.push(opts.before);
  }
  if (opts.level === "error") where.push("(status >= 400 OR error IS NOT NULL)");
  else if (opts.level === "ok") where.push("(status IS NULL OR status < 400) AND error IS NULL");
  if (opts.q) {
    const like = `%${escapeSqlLike(opts.q)}%`;
    where.push(
      "(category LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR COALESCE(entity_id, '') LIKE ? ESCAPE '\\' OR COALESCE(url, '') LIKE ? ESCAPE '\\' OR COALESCE(error, '') LIKE ? ESCAPE '\\' OR COALESCE(metadata, '') LIKE ? ESCAPE '\\')",
    );
    params.push(like, like, like, like, like, like);
  }
  params.push(opts.limit + 1);
  return {
    sql: `SELECT id, category, entity_type, entity_id, action, method, url, status, error, metadata, created_at
          FROM admin_logs WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`,
    params,
  };
}

adminLogs.get("/system", async (c) => {
  c.header("Cache-Control", "no-store");
  const limit = Number(c.req.query("limit") ?? 100);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    return c.json({ ok: false, error: "bad limit, 1..200 required" }, 400);
  }
  const rawLevel = c.req.query("level");
  if (rawLevel !== undefined && rawLevel !== "ok" && rawLevel !== "error") {
    return c.json({ ok: false, error: "bad level, ok|error required" }, 400);
  }
  let q: string | undefined;
  try {
    q = parseLogSearch(c.req.queries("q"));
  } catch (error) {
    return c.json({ ok: false, error: (error as Error).message }, 400);
  }
  const query = buildSystemLogQuery({
    until: c.req.query("until_iso") ?? new Date().toISOString(),
    before: c.req.query("before"),
    level: rawLevel,
    q,
    limit,
  });
  try {
    const res = await c.env.DB.prepare(query.sql)
      .bind(...query.params)
      .all<SystemAdminLogRow>();
    const rows = res.results ?? [];
    const logs = rows.slice(0, limit).map((r) => ({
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
    return c.json({ ok: true, logs, next_before: rows.length > limit ? (logs.at(-1)?.createdAt ?? null) : null });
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
    const res = await c.env.DB.prepare(`DELETE FROM ${scope.table} WHERE updated_at < ?`).bind(before).run();
    return c.json({ ok: true, scope: body.scope, deleted: Number(res.meta?.changes ?? 0), before });
  } catch (e: any) {
    return c.json({ ok: false, status: 502, error: e?.message || "clean failed" }, 502);
  }
});
