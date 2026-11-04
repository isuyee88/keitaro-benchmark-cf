// routes/admin.ts —— 7 个对象的 REST CRUD（/api/admin/<entity>）。
// 统一守卫：src/app.ts 的 requireAdmin 已覆盖 /api/admin/*；本文件不再重复鉴权。
// 语义：GET 列表 / GET :id / POST 创建 / PUT :id 全量替换 / DELETE :id。
import { Hono } from "hono";
import type { Context } from "hono";

import type { Env } from "../types";
import {
  ENTITIES,
  type EntityDef,
  type EntityName,
  deleteEntity,
  getEntityById,
  insertEntity,
  listEntity,
  updateEntity,
} from "../lib/entities";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

function isUniqueError(e: unknown): boolean {
  return /UNIQUE constraint failed/i.test(e instanceof Error ? e.message : String(e));
}

async function readObject(c: Context<{ Bindings: Env }>): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function validationError(c: Context<{ Bindings: Env }>, issues: { path: PropertyKey[]; message: string }[]) {
  return c.json(
    {
      ok: false,
      status: 400,
      error: "validation failed",
      issues: issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    },
    400
  );
}

export function entityRoutes(name: EntityName): Hono<{ Bindings: Env }> {
  const def: EntityDef = ENTITIES[name];
  const r = new Hono<{ Bindings: Env }>();

  r.get("/", async (c) => {
    const rawLimit = c.req.query("limit");
    const rawOffset = c.req.query("offset");
    const limit = rawLimit ? Number(rawLimit) : DEFAULT_LIMIT;
    const offset = rawOffset ? Number(rawOffset) : 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      return c.json({ ok: false, status: 400, error: `bad ?limit=, 1..${MAX_LIMIT}` }, 400);
    }
    if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) {
      return c.json({ ok: false, status: 400, error: "bad ?offset=" }, 400);
    }
    const q = listEntity(def, limit, offset);
    const res = await c.env.DB.prepare(q.sql)
      .bind(...q.params)
      .all();
    return c.json({ ok: true, limit, offset, rows: res.results ?? [] });
  });

  r.get("/:id", async (c) => {
    const q = getEntityById(def, c.req.param("id"));
    const row = await c.env.DB.prepare(q.sql)
      .bind(...q.params)
      .first();
    if (!row) return c.json({ ok: false, status: 404, error: "not found" }, 404);
    return c.json({ ok: true, row });
  });

  r.post("/", async (c) => {
    const body = await readObject(c);
    if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
    const parsed = def.schema.safeParse(body);
    if (!parsed.success) return validationError(c, parsed.error.issues);

    const id = crypto.randomUUID();
    const q = insertEntity(def, id, parsed.data);
    try {
      await c.env.DB.prepare(q.sql)
        .bind(...q.params)
        .run();
    } catch (e) {
      if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
      throw e;
    }
    const g = getEntityById(def, id);
    const row = await c.env.DB.prepare(g.sql)
      .bind(...g.params)
      .first();
    return c.json({ ok: true, row }, 201);
  });

  r.put("/:id", async (c) => {
    const body = await readObject(c);
    if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
    const parsed = def.schema.safeParse(body);
    if (!parsed.success) return validationError(c, parsed.error.issues);

    const id = c.req.param("id");
    const q = updateEntity(def, id, parsed.data);
    let changes = 0;
    try {
      const res = await c.env.DB.prepare(q.sql)
        .bind(...q.params)
        .run();
      changes = Number(res.meta?.changes ?? 0);
    } catch (e) {
      if (isUniqueError(e)) return c.json({ ok: false, status: 409, error: "unique constraint violated" }, 409);
      throw e;
    }
    if (changes === 0) return c.json({ ok: false, status: 404, error: "not found" }, 404);

    const g = getEntityById(def, id);
    const row = await c.env.DB.prepare(g.sql)
      .bind(...g.params)
      .first();
    return c.json({ ok: true, row });
  });

  r.delete("/:id", async (c) => {
    const q = deleteEntity(def, c.req.param("id"));
    const res = await c.env.DB.prepare(q.sql)
      .bind(...q.params)
      .run();
    if (Number(res.meta?.changes ?? 0) === 0) {
      return c.json({ ok: false, status: 404, error: "not found" }, 404);
    }
    return c.json({ ok: true, deleted: true });
  });

  return r;
}
