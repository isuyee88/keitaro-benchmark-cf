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

export const adminLogs = new Hono<{ Bindings: Env }>();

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
