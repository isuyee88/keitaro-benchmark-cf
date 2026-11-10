import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../types";
import { setFlowFavourite } from "../lib/flow-favourites";
import { favouriteFlowCatalog, insertFavouriteFlow } from "../lib/flow-favourite-insert";

const payload = z.object({ is_favourite: z.boolean() }).strict();
const objectId = z.string().regex(/^[1-9]\d{0,18}$/);
const insertPayload = z.object({ source_flow_id: objectId, target_campaign_id: objectId }).strict();
const pageNumber = (maximum: number, fallback: number) =>
  z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .refine((value) => value <= maximum)
    .default(fallback);
const catalogQuery = z
  .object({
    q: z.string().trim().max(200).default(""),
    page: pageNumber(1_000_000, 1),
    page_size: pageNumber(100, 20),
  })
  .strict();

/** Mounted beneath the existing admin guard. Star metadata does not publish traffic KV. */
export const flowFavourites = new Hono<{ Bindings: Env }>();
flowFavourites.get("/favourites/catalog", async (c) => {
  if (Object.values(c.req.queries()).some((values) => values.length !== 1))
    return c.json({ ok: false, status: 400, error: "Favourite catalog query parameters must not be repeated" }, 400);
  const parsed = catalogQuery.safeParse(c.req.query());
  if (!parsed.success) return c.json({ ok: false, status: 400, error: "Invalid favourite catalog query" }, 400);
  try {
    const { q, page, page_size } = parsed.data;
    return c.json(await favouriteFlowCatalog(c.env.DB, q, page, page_size));
  } catch {
    return c.json({ ok: false, status: 500, error: "Unable to load favourite Flows" }, 500);
  }
});
flowFavourites.post("/favourites/insert", async (c) => {
  const parsed = insertPayload.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ ok: false, status: 400, error: "Choose valid source Flow and target Campaign ids" }, 400);
  try {
    const result = await insertFavouriteFlow(
      c.env.DB,
      c.env.DOMAIN_CONFIG_CACHE,
      parsed.data.source_flow_id,
      parsed.data.target_campaign_id,
      c.req.url,
    );
    return result.ok ? c.json(result, 201) : c.json(result, result.status);
  } catch {
    return c.json(
      { ok: false, status: 500, code: "insert_outcome_unknown", error: "Unable to insert favourite Flow" },
      500,
    );
  }
});
flowFavourites.put("/:id/favourite", async (c) => {
  const id = c.req.param("id");
  if (!/^[1-9]\d{0,18}$/.test(id)) return c.json({ ok: false, status: 400, error: "invalid Flow id" }, 400);
  const parsed = payload.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ ok: false, status: 400, error: "is_favourite must be a boolean" }, 400);
  try {
    const row = await setFlowFavourite(c.env.DB, id, parsed.data.is_favourite);
    if (!row) return c.json({ ok: false, status: 404, error: "Flow not found" }, 404);
    return c.json({ ok: true, row });
  } catch {
    return c.json({ ok: false, status: 500, error: "Unable to save Flow favourite" }, 500);
  }
});
