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
  archiveEntity,
  getEntityById,
  insertEntity,
  listEntity,
  updateEntity,
} from "../lib/entities";
import { removeOfferConfig, syncOfferConfig } from "../lib/offer-config";
import { syncCampaignConfig, tombstoneCampaignConfig } from "../lib/campaign-config";
import { removeCampaignFlows, syncCampaignFlows } from "../lib/flow-config";
import { removeLandingConfig, syncLandingConfig } from "../lib/landing-config";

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

/** 对象写穿 KV：失败只影响缓存新鲜度，不回滚已提交的 D1 写。 */
async function syncOfferCache(
  c: Context<{ Bindings: Env }>,
  name: EntityName,
  row: Record<string, unknown> | null | undefined
): Promise<void> {
  if (!row) return;
  try {
    if (name === "offers") await syncOfferConfig(c.env.DOMAIN_CONFIG_CACHE, row);
    else if (name === "campaigns") await syncCampaignConfig(c.env.DOMAIN_CONFIG_CACHE, row);
    else if (name === "flows") await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, row.campaign_id as string | null);
    else if (name === "landings") await syncLandingConfig(c.env.DOMAIN_CONFIG_CACHE, row);
  } catch {
    /* KV 故障：TTL 或下次保存重试 */
  }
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
    await syncOfferCache(c, name, row as Record<string, unknown> | null);
    return c.json({ ok: true, row }, 201);
  });

  r.put("/:id", async (c) => {
    const body = await readObject(c);
    if (!body) return c.json({ ok: false, status: 400, error: "JSON object body required" }, 400);
    const parsed = def.schema.safeParse(body);
    if (!parsed.success) return validationError(c, parsed.error.issues);

    const id = c.req.param("id");
    // flow 改挂 campaign 时，旧 campaign 的快照也要重建（否则旧列表残留该 flow）。
    let prevFlowCampaign: string | null = null;
    if (name === "flows") {
      const prev = await c.env.DB.prepare("SELECT campaign_id FROM flows WHERE id = ?").bind(id).first<{ campaign_id: string | null }>();
      prevFlowCampaign = prev?.campaign_id ?? null;
    }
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
    await syncOfferCache(c, name, row as Record<string, unknown> | null);
    if (name === "flows" && prevFlowCampaign && prevFlowCampaign !== (row as Record<string, unknown> | null)?.campaign_id) {
      try {
        await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, prevFlowCampaign);
      } catch {
        /* KV 故障：TTL 或下次保存重试 */
      }
    }
    return c.json({ ok: true, row });
  });

  r.delete("/:id", async (c) => {
    const id = c.req.param("id");
    // F7 #7：DELETE = 归档（软删除），永久删除走 /api/admin/archive/*。
    // flow 归档前先取 campaign_id，归档后才能重建快照。
    let flowCampaign: string | null = null;
    if (name === "flows") {
      const prev = await c.env.DB.prepare("SELECT campaign_id FROM flows WHERE id = ?").bind(id).first<{ campaign_id: string | null }>();
      flowCampaign = prev?.campaign_id ?? null;
    }
    const q = archiveEntity(def, id);
    const res = await c.env.DB.prepare(q.sql)
      .bind(...q.params)
      .run();
    if (Number(res.meta?.changes ?? 0) === 0) {
      return c.json({ ok: false, status: 404, error: "not found" }, 404);
    }
    if (name === "offers") {
      try {
        await removeOfferConfig(c.env.DOMAIN_CONFIG_CACHE, id);
      } catch {
        /* KV 故障：TTL 到期后自然失效 */
      }
    } else if (name === "campaigns") {
      try {
        // 墓碑而非删键：点击侧对缺失键 fail-open，直接删会让已签发链接继续跑。
        await tombstoneCampaignConfig(c.env.DOMAIN_CONFIG_CACHE, id);
        await removeCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, id);
      } catch {
        /* KV 故障：TTL 到期后自然失效 */
      }
    } else if (name === "flows") {
      try {
        await syncCampaignFlows(c.env.DOMAIN_CONFIG_CACHE, c.env.DB, flowCampaign);
      } catch {
        /* KV 故障：TTL 到期后自然失效 */
      }
    } else if (name === "landings") {
      try {
        await removeLandingConfig(c.env.DOMAIN_CONFIG_CACHE, id);
      } catch {
        /* KV 故障：TTL 到期后自然失效 */
      }
    }
    return c.json({ ok: true, archived: true });
  });

  return r;
}
